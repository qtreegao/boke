using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace Podcut
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--self-test")
            {
                SelfTest.Run();
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new TrayAppContext());
        }
    }

    internal sealed class TrayAppContext : ApplicationContext
    {
        private readonly LocalServer server;
        private readonly NotifyIcon tray;

        public TrayAppContext()
        {
            server = new LocalServer();
            server.Start();
            ContextMenuStrip menu = new ContextMenuStrip();
            ToolStripMenuItem open = new ToolStripMenuItem("打开播刻");
            open.Click += delegate { OpenApp(); };
            ToolStripMenuItem quit = new ToolStripMenuItem("退出");
            quit.Click += delegate { ExitThread(); };
            menu.Items.Add(open);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(quit);
            tray = new NotifyIcon();
            tray.Icon = SystemIcons.Application;
            tray.Text = "播刻 · 播客剪辑";
            tray.ContextMenuStrip = menu;
            tray.Visible = true;
            tray.DoubleClick += delegate { OpenApp(); };
            OpenApp();
        }

        private void OpenApp()
        {
            string url = server.Url;
            string[] chromeCandidates = new string[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Google\\Chrome\\Application\\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft\\Edge\\Application\\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft\\Edge\\Application\\msedge.exe")
            };
            foreach (string candidate in chromeCandidates)
            {
                if (!File.Exists(candidate)) continue;
                try
                {
                    ProcessStartInfo info = new ProcessStartInfo(candidate, "--app=\"" + url + "\"");
                    info.UseShellExecute = false;
                    Process.Start(info);
                    return;
                }
                catch { }
            }
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
            catch { MessageBox.Show("无法启动浏览器。请安装最新版 Chrome 或 Edge 后重试。", "播刻", MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }

        protected override void ExitThreadCore()
        {
            try { tray.Visible = false; tray.Dispose(); } catch { }
            try { server.Stop(); } catch { }
            base.ExitThreadCore();
        }
    }

    internal sealed class LocalServer
    {
        private TcpListener listener;
        private Thread acceptThread;
        private volatile bool stopping;
        private int port;

        public string Url { get { return "http://127.0.0.1:" + port + "/"; } }

        public void Start()
        {
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            port = ((IPEndPoint)listener.LocalEndpoint).Port;
            stopping = false;
            acceptThread = new Thread(AcceptLoop);
            acceptThread.IsBackground = true;
            acceptThread.Name = "Podcut local web host";
            acceptThread.Start();
        }

        public void Stop()
        {
            stopping = true;
            if (listener != null) listener.Stop();
        }

        private void AcceptLoop()
        {
            while (!stopping)
            {
                try
                {
                    TcpClient client = listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(delegate(object ignored) { HandleClient(client); });
                }
                catch (SocketException) { if (!stopping) Thread.Sleep(25); }
                catch (ObjectDisposedException) { break; }
            }
        }

        private void HandleClient(TcpClient client)
        {
            using (client)
            {
                client.ReceiveTimeout = 300000;
                client.SendTimeout = 300000;
                NetworkStream stream = client.GetStream();
                try
                {
                    string headerText = ReadHeaders(stream);
                    if (String.IsNullOrEmpty(headerText)) return;
                    string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    string[] requestLine = lines[0].Split(' ');
                    if (requestLine.Length < 2) { Respond(stream, 400, "Bad Request", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Bad request")); return; }
                    string method = requestLine[0].ToUpperInvariant();
                    string path;
                    try { path = new Uri(new Uri(Url), requestLine[1]).AbsolutePath; }
                    catch { path = "/"; }
                    Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    for (int i = 1; i < lines.Length; i++)
                    {
                        int colon = lines[i].IndexOf(':');
                        if (colon > 0) headers[lines[i].Substring(0, colon).Trim()] = lines[i].Substring(colon + 1).Trim();
                    }
                    string expectedHost = "127.0.0.1:" + port;
                    string host;
                    if (headers.TryGetValue("Host", out host) && !String.Equals(host, expectedHost, StringComparison.OrdinalIgnoreCase))
                    { Respond(stream, 403, "Forbidden", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Forbidden")); return; }

                    if (method == "GET")
                    {
                        if (path == "/favicon.ico") { Respond(stream, 204, "No Content", "image/x-icon", new byte[0]); return; }
                        ServeAsset(stream, path);
                        return;
                    }
                    if (method == "POST" && path == "/api/transcribe")
                    {
                        string origin;
                        if (headers.TryGetValue("Origin", out origin) && !String.Equals(origin, "http://127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
                        { Respond(stream, 403, "Forbidden", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"拒绝来自其他网页的请求\"}")); return; }
                        int length;
                        if (!headers.ContainsKey("Content-Length") || !Int32.TryParse(headers["Content-Length"], out length) || length < 0 || length > 500 * 1024 * 1024)
                        { Respond(stream, 413, "Payload Too Large", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"音频文件过大或请求无效（上限 500 MB）\"}")); return; }
                        byte[] body = ReadExactly(stream, length);
                        string contentType;
                        if (!headers.TryGetValue("Content-Type", out contentType)) { Respond(stream, 400, "Bad Request", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"缺少表单数据\"}")); return; }
                        Dictionary<string, byte[]> fields = ParseMultipart(body, contentType);
                        byte[] result = Transcribe(fields);
                        Respond(stream, 200, "OK", "application/json; charset=utf-8", result);
                        return;
                    }
                    if (method == "POST" && path == "/api/transcribe-local")
                    {
                        string origin;
                        if (headers.TryGetValue("Origin", out origin) && !String.Equals(origin, "http://127.0.0.1:" + port, StringComparison.OrdinalIgnoreCase))
                        { Respond(stream, 403, "Forbidden", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"拒绝来自其他网页的请求\"}")); return; }
                        int length;
                        if (!headers.ContainsKey("Content-Length") || !Int32.TryParse(headers["Content-Length"], out length) || length < 0 || length > 500 * 1024 * 1024)
                        { Respond(stream, 413, "Payload Too Large", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"音频文件过大或请求无效（上限 500 MB）\"}")); return; }
                        byte[] body = ReadExactly(stream, length);
                        string contentType;
                        if (!headers.TryGetValue("Content-Type", out contentType)) { Respond(stream, 400, "Bad Request", "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"error\":\"缺少表单数据\"}")); return; }
                        Dictionary<string, byte[]> fields = ParseMultipart(body, contentType);
                        byte[] result = TranscribeLocal(fields);
                        Respond(stream, 200, "OK", "application/json; charset=utf-8", result);
                        return;
                    }
                    Respond(stream, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not found"));
                }
                catch (RemoteApiException ex)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes("{\"error\":" + JsonString(ex.Message) + "}");
                    try { Respond(stream, 502, "Bad Gateway", "application/json; charset=utf-8", bytes); } catch { }
                }
                catch (Exception ex)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes("{\"error\":" + JsonString("本地处理失败：" + ex.Message) + "}");
                    try { Respond(stream, 500, "Internal Server Error", "application/json; charset=utf-8", bytes); } catch { }
                }
            }
        }

        private static string ReadHeaders(Stream stream)
        {
            MemoryStream memory = new MemoryStream();
            int state = 0;
            while (memory.Length < 65536)
            {
                int value = stream.ReadByte();
                if (value < 0) return null;
                memory.WriteByte((byte)value);
                if ((state == 0 || state == 2) && value == 13) state++;
                else if ((state == 1 || state == 3) && value == 10) state++;
                else state = value == 13 ? 1 : 0;
                if (state == 4) break;
            }
            string text = Encoding.ASCII.GetString(memory.ToArray());
            return text.EndsWith("\r\n\r\n") ? text.Substring(0, text.Length - 4) : text;
        }

        private static byte[] ReadExactly(Stream stream, int count)
        {
            byte[] data = new byte[count];
            int offset = 0;
            while (offset < count)
            {
                int read = stream.Read(data, offset, Math.Min(65536, count - offset));
                if (read <= 0) throw new IOException("音频请求未完整传输");
                offset += read;
            }
            return data;
        }

        private void ServeAsset(Stream stream, string path)
        {
            string name = path == "/" || path == "/index.html" ? "index.html" : path.TrimStart('/');
            string resourceName;
            string contentType;
            if (name == "index.html") { resourceName = "Podcut.index.html"; contentType = "text/html; charset=utf-8"; }
            else if (name == "styles.css") { resourceName = "Podcut.styles.css"; contentType = "text/css; charset=utf-8"; }
            else if (name == "app.js") { resourceName = "Podcut.app.js"; contentType = "application/javascript; charset=utf-8"; }
            else { Respond(stream, 404, "Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not found")); return; }
            using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName))
            {
                if (resource == null) { Respond(stream, 500, "Internal Server Error", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Application resource missing")); return; }
                using (MemoryStream memory = new MemoryStream())
                {
                    resource.CopyTo(memory);
                    Respond(stream, 200, "OK", contentType, memory.ToArray());
                }
            }
        }

        private static void Respond(Stream stream, int status, string phrase, string contentType, byte[] body)
        {
            string header = "HTTP/1.1 " + status + " " + phrase + "\r\n" +
                "Content-Type: " + contentType + "\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: no-store\r\n" +
                "X-Content-Type-Options: nosniff\r\n" +
                "Connection: close\r\n\r\n";
            byte[] prefix = Encoding.ASCII.GetBytes(header);
            stream.Write(prefix, 0, prefix.Length);
            if (body.Length > 0) stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static Dictionary<string, byte[]> ParseMultipart(byte[] body, string contentType)
        {
            Match match = Regex.Match(contentType, "boundary=(?:\"([^\"]+)\"|([^;]+))", RegexOptions.IgnoreCase);
            if (!match.Success) throw new IOException("表单边界无效");
            string boundary = match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value.Trim();
            byte[] marker = Encoding.ASCII.GetBytes("--" + boundary);
            byte[] headerEndMarker = new byte[] { 13, 10, 13, 10 };
            byte[] nextMarker = Encoding.ASCII.GetBytes("\r\n--" + boundary);
            Dictionary<string, byte[]> fields = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            int cursor = 0;
            while (true)
            {
                int start = IndexOf(body, marker, cursor);
                if (start < 0) break;
                int headersStart = start + marker.Length;
                if (headersStart + 1 < body.Length && body[headersStart] == 45 && body[headersStart + 1] == 45) break;
                if (headersStart + 1 < body.Length && body[headersStart] == 13 && body[headersStart + 1] == 10) headersStart += 2;
                int headerEnd = IndexOf(body, headerEndMarker, headersStart);
                if (headerEnd < 0) break;
                int dataStart = headerEnd + headerEndMarker.Length;
                int dataEnd = IndexOf(body, nextMarker, dataStart);
                if (dataEnd < 0) break;
                string headers = Encoding.UTF8.GetString(body, headersStart, headerEnd - headersStart);
                Match nameMatch = Regex.Match(headers, "name=\"([^\"]+)\"", RegexOptions.IgnoreCase);
                if (nameMatch.Success)
                {
                    string name = nameMatch.Groups[1].Value;
                    byte[] value = new byte[dataEnd - dataStart];
                    Buffer.BlockCopy(body, dataStart, value, 0, value.Length);
                    fields[name] = value;
                }
                cursor = dataEnd + 2;
            }
            return fields;
        }

        internal static Dictionary<string, byte[]> ParseForTest(byte[] body, string contentType)
        {
            return ParseMultipart(body, contentType);
        }

        private static int IndexOf(byte[] source, byte[] pattern, int start)
        {
            if (pattern.Length == 0) return start;
            for (int i = start; i <= source.Length - pattern.Length; i++)
            {
                int j = 0;
                while (j < pattern.Length && source[i + j] == pattern[j]) j++;
                if (j == pattern.Length) return i;
            }
            return -1;
        }

        private static byte[] Transcribe(Dictionary<string, byte[]> fields)
        {
            byte[] file;
            if (!fields.TryGetValue("file", out file) || file.Length == 0) throw new RemoteApiException("没有收到音频文件");
            string endpoint = GetField(fields, "remoteUrl");
            Uri uri;
            if (!Uri.TryCreate(endpoint, UriKind.Absolute, out uri) || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
                throw new RemoteApiException("转写地址无效，请在设置中填写 http:// 或 https:// 地址");
            string model = String.IsNullOrWhiteSpace(GetField(fields, "model")) ? "whisper-1" : GetField(fields, "model");
            string key = GetField(fields, "apiKey");
            string language = GetField(fields, "language");
            string boundary = "----PodcutForm" + Guid.NewGuid().ToString("N");
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(uri);
            request.Method = "POST";
            request.ContentType = "multipart/form-data; boundary=" + boundary;
            request.Timeout = 600000;
            request.ReadWriteTimeout = 600000;
            request.AllowAutoRedirect = false;
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
            if (!String.IsNullOrWhiteSpace(key)) request.Headers[HttpRequestHeader.Authorization] = "Bearer " + key;
            try
            {
                using (Stream output = request.GetRequestStream())
                {
                    WriteField(output, boundary, "model", model);
                    WriteField(output, boundary, "response_format", "verbose_json");
                    WriteField(output, boundary, "timestamp_granularities[]", "word");
                    if (!String.IsNullOrWhiteSpace(language)) WriteField(output, boundary, "language", language);
                    WriteAscii(output, "--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"recording" + SafeExtension(GetField(fields, "fileName")) + "\"\r\nContent-Type: " + MimeType(GetField(fields, "fileName")) + "\r\n\r\n");
                    output.Write(file, 0, file.Length);
                    WriteAscii(output, "\r\n--" + boundary + "--\r\n");
                }
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                using (Stream input = response.GetResponseStream())
                using (MemoryStream output = new MemoryStream())
                {
                    input.CopyTo(output);
                    return output.ToArray();
                }
            }
            catch (WebException ex)
            {
                string detail;
                if (ex.Status == WebExceptionStatus.SecureChannelFailure || ex.Status == WebExceptionStatus.TrustFailure)
                {
                    detail = "无法与转写服务 " + uri.Host + " 建立 HTTPS 安全连接。请确认 API 地址正确、系统日期时间准确，并检查网络代理或防火墙是否拦截/替换了服务证书。若服务运行在本机，可在设置中填写它提供的本地 HTTP 接口地址。";
                }
                else if (ex.Status == WebExceptionStatus.NameResolutionFailure)
                {
                    detail = "无法解析转写服务域名 " + uri.Host + "。请检查网络连接、DNS 或 API 地址。";
                }
                else if (ex.Status == WebExceptionStatus.ConnectFailure || ex.Status == WebExceptionStatus.Timeout)
                {
                    detail = "无法连接转写服务 " + uri.Host + "。请检查服务是否可访问、端口/代理设置和防火墙。";
                }
                else detail = ex.Message;
                HttpWebResponse response = ex.Response as HttpWebResponse;
                if (response != null)
                {
                    using (Stream input = response.GetResponseStream())
                    using (StreamReader reader = new StreamReader(input, Encoding.UTF8))
                    {
                        string body = reader.ReadToEnd();
                        if (!String.IsNullOrWhiteSpace(body)) detail = "转写服务返回 HTTP " + (int)response.StatusCode + "：" + body;
                    }
                    response.Close();
                }
                throw new RemoteApiException(detail);
            }
            catch (Exception ex) { throw new RemoteApiException("无法连接转写服务：" + ex.Message); }
        }

        private static byte[] TranscribeLocal(Dictionary<string, byte[]> fields)
        {
            byte[] file;
            if (!fields.TryGetValue("file", out file) || file.Length == 0) throw new RemoteApiException("没有收到音频文件");
            string baseDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string whisperExe = Path.Combine(baseDir, "offline-payload", "whisper", "Release", "whisper-cli.exe");
            string model = Path.Combine(baseDir, "offline-payload", "ggml-small-q5_1.bin");
            if (!File.Exists(whisperExe) || !File.Exists(model))
                throw new RemoteApiException("本地 Whisper 组件或 small 模型未找到。请使用完整的离线版目录，并确保 offline-payload 文件夹与 EXE 在一起。");
            string tempRoot = Path.Combine(Path.GetTempPath(), "PodcutWhisper", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tempRoot);
            string input = Path.Combine(tempRoot, "input.wav");
            string outputBase = Path.Combine(tempRoot, "result");
            try
            {
                File.WriteAllBytes(input, file);
                string language = GetField(fields, "language");
                if (String.IsNullOrWhiteSpace(language)) language = "zh";
                ProcessStartInfo info = new ProcessStartInfo();
                info.FileName = whisperExe;
                info.WorkingDirectory = Path.GetDirectoryName(whisperExe);
                info.Arguments = "--model " + QuoteArg(model) +
                    " --file " + QuoteArg(input) +
                    " --language " + QuoteArg(language) +
                    " --output-json --output-json-full --output-file " + QuoteArg(outputBase) +
                    " --no-prints --no-gpu --threads " + Math.Max(2, Math.Min(Environment.ProcessorCount, 8));
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardOutput = true;
                info.RedirectStandardError = true;
                using (Process process = new Process())
                {
                    process.StartInfo = info;
                    process.Start();
                    string stdout = process.StandardOutput.ReadToEnd();
                    string stderr = process.StandardError.ReadToEnd();
                    if (!process.WaitForExit(30 * 60 * 1000))
                    {
                        try { process.Kill(); } catch { }
                        throw new RemoteApiException("本地 Whisper 识别超过 30 分钟，已停止。可以减少音频长度后重试。");
                    }
                    if (process.ExitCode != 0)
                    {
                        string detail = String.IsNullOrWhiteSpace(stderr) ? stdout : stderr;
                        throw new RemoteApiException("本地 Whisper 运行失败：" + detail.Trim());
                    }
                }
                string jsonPath = outputBase + ".json";
                if (!File.Exists(jsonPath)) throw new RemoteApiException("本地 Whisper 没有生成识别结果。");
                return File.ReadAllBytes(jsonPath);
            }
            catch (RemoteApiException) { throw; }
            catch (Exception ex) { throw new RemoteApiException("本地 Whisper 处理失败：" + ex.Message); }
            finally
            {
                try { if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, true); } catch { }
            }
        }

        private static string QuoteArg(string value)
        {
            return "\"" + (value ?? String.Empty).Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
        }

        private static string GetField(Dictionary<string, byte[]> fields, string name)
        {
            byte[] value;
            return fields.TryGetValue(name, out value) ? Encoding.UTF8.GetString(value) : String.Empty;
        }

        private static void WriteField(Stream stream, string boundary, string name, string value)
        {
            WriteAscii(stream, "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + name + "\"\r\n\r\n");
            byte[] content = Encoding.UTF8.GetBytes(value ?? String.Empty);
            stream.Write(content, 0, content.Length);
            WriteAscii(stream, "\r\n");
        }

        private static void WriteAscii(Stream stream, string text)
        {
            byte[] bytes = Encoding.ASCII.GetBytes(text);
            stream.Write(bytes, 0, bytes.Length);
        }

        private static string SafeExtension(string fileName)
        {
            string extension = Path.GetExtension(fileName ?? String.Empty).ToLowerInvariant();
            return Regex.IsMatch(extension, "^\\.[a-z0-9]{1,8}$") ? extension : ".wav";
        }

        private static string MimeType(string fileName)
        {
            switch (SafeExtension(fileName))
            {
                case ".mp3": return "audio/mpeg";
                case ".m4a": return "audio/mp4";
                case ".aac": return "audio/aac";
                case ".flac": return "audio/flac";
                case ".ogg": return "audio/ogg";
                case ".opus": return "audio/ogg";
                default: return "audio/wav";
            }
        }

        private static string JsonString(string value)
        {
            StringBuilder result = new StringBuilder("\"");
            foreach (char c in value ?? String.Empty)
            {
                if (c == '"') result.Append("\\\"");
                else if (c == '\\') result.Append("\\\\");
                else if (c == '\r') result.Append("\\r");
                else if (c == '\n') result.Append("\\n");
                else if (c == '\t') result.Append("\\t");
                else if (c < 32) result.Append(" ");
                else result.Append(c);
            }
            result.Append('"');
            return result.ToString();
        }
    }

    internal sealed class RemoteApiException : Exception
    {
        public RemoteApiException(string message) : base(message) { }
    }

    internal static class SelfTest
    {
        public static void Run()
        {
            byte[] body = Encoding.UTF8.GetBytes("--unit\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-1\r\n--unit\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.m4a\"\r\nContent-Type: audio/mp4\r\n\r\nabc123\r\n--unit--\r\n");
            Dictionary<string, byte[]> parsed = LocalServer.ParseForTest(body, "multipart/form-data; boundary=unit");
            if (Encoding.UTF8.GetString(parsed["model"]) != "whisper-1" || Encoding.UTF8.GetString(parsed["file"]) != "abc123")
                throw new InvalidOperationException("Multipart parsing test failed");
            LocalServer server = new LocalServer();
            server.Start();
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(server.Url);
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    string html = reader.ReadToEnd();
                    if (response.StatusCode != HttpStatusCode.OK || html.IndexOf("播刻", StringComparison.Ordinal) < 0)
                        throw new InvalidOperationException("Local app host smoke test failed");
                }
                Console.WriteLine("Self-test passed: embedded UI served and transcription form parsed.");
            }
            finally { server.Stop(); }
        }
    }
}
