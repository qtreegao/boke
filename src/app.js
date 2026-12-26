(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    sourceFile: null, sourceBuffer: null, musicFile: null, musicBuffer: null,
    tokens: [], originalTokens: [], groups: [], duration: 0, audioContext: null,
    playback: null, playhead: 0, speed: 1, pendingProject: null, cancelExport: false
  };
  const el = {
    sourceFile: $('sourceFile'), sourceDrop: $('sourceDrop'), sourceName: $('sourceName'), sourceDetails: $('sourceDetails'), sourceCard: $('sourceCard'), sourceStatus: $('sourceStatus'),
    musicFile: $('musicFile'), musicDrop: $('musicDrop'), musicName: $('musicName'), musicCard: $('musicCard'), musicDuration: $('musicDuration'), musicEnabled: $('musicEnabled'), musicLoop: $('musicLoop'), musicVolume: $('musicVolume'), volumeLabel: $('volumeLabel'), fadeIn: $('fadeIn'), fadeOut: $('fadeOut'),
    transcribe: $('transcribeButton'), asrHint: $('asrHint'), endpoint: $('apiEndpoint'), model: $('apiModel'), key: $('apiKey'), language: $('apiLanguage'), mode: $('transcribeMode'), settings: $('settingsDialog'),
    transcriptList: $('transcriptList'), emptyTranscript: $('emptyTranscript'), transcriptScroll: $('transcriptScroll'), transcriptMeta: $('transcriptMeta'), deleteSelection: $('deleteSelection'), undoCuts: $('undoCuts'), cutCount: $('cutCount'),
    waveform: $('waveform'), waveEmpty: $('waveEmpty'), wavehead: $('wavehead'), play: $('playButton'), playIcon: $('playIcon'), seek: $('seekRange'), currentTime: $('currentTime'), totalTime: $('totalTime'), waveDuration: $('timelineDuration'), waveMid: $('waveMid'), waveEnd: $('waveEnd'),
    export: $('exportButton'), exportDialog: $('exportDialog'), exportStatus: $('exportStatus'), exportProgress: $('exportProgress'), exportPercent: $('exportPercent'), toast: $('toast'), projectName: $('projectName')
  };

  const settingsKey = 'podcut-settings-v1';
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) || '{}');
    el.mode.value = saved.mode || 'local';
    el.endpoint.value = saved.endpoint || 'https://api.openai.com/v1/audio/transcriptions';
    el.model.value = saved.model || 'whisper-1';
    el.language.value = saved.language || 'zh';
  } catch (_) {
    el.mode.value = 'local';
    el.endpoint.value = 'https://api.openai.com/v1/audio/transcriptions';
    el.model.value = 'whisper-1';
    el.language.value = 'zh';
  }

  function showToast(message, duration = 2800) {
    el.toast.textContent = message;
    el.toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => el.toast.classList.remove('show'), duration);
  }
  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const secs = whole % 60;
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}` : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  function safeStem(name) { return (name || '播客音频').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').trim() || '播客音频'; }
  function getAudioContext() {
    if (!state.audioContext) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      state.audioContext = new Ctx();
    }
    return state.audioContext;
  }
  function updateButtons() {
    const hasSource = !!state.sourceBuffer;
    el.transcribe.disabled = !hasSource;
    el.play.disabled = !hasSource;
    el.seek.disabled = !hasSource;
    el.export.disabled = !hasSource || state.tokens.length === 0;
    el.undoCuts.disabled = state.tokens.length === state.originalTokens.length || !state.originalTokens.length;
    if (!state.originalTokens.length) el.cutCount.textContent = '尚未识别';
    else {
      const removed = state.originalTokens.length - state.tokens.length;
      el.cutCount.textContent = removed ? `已剪除 ${removed} 词` : `${state.originalTokens.length} 个词`;
    }
    if (!hasSource) {
      el.currentTime.textContent = '00:00'; el.totalTime.textContent = '00:00';
      el.waveDuration.textContent = '00:00'; el.waveEnd.textContent = '00:00'; el.waveMid.textContent = '00:00';
    }
  }
  function buildTimeline(tokens = state.tokens) {
    const sorted = [...tokens].sort((a, b) => a.index - b.index);
    const runs = [];
    for (const token of sorted) {
      if (!Number.isFinite(token.start) || !Number.isFinite(token.end) || token.end <= token.start) continue;
      const last = runs[runs.length - 1];
      if (last && token.index === last.lastIndex + 1 && token.start >= last.end - 0.02) {
        last.end = Math.max(last.end, token.end); last.lastIndex = token.index;
      } else runs.push({ start: token.start, end: token.end, lastIndex: token.index });
    }
    let cursor = 0;
    return runs.map((run, i) => {
      const entry = { ...run, outStart: cursor, outEnd: cursor + run.end - run.start };
      cursor = entry.outEnd + (i < runs.length - 1 ? 0.11 : 0);
      return entry;
    });
  }
  function updateTimelineUI() {
    const timeline = buildTimeline();
    const duration = timeline.length ? timeline[timeline.length - 1].outEnd : 0;
    el.totalTime.textContent = formatTime(duration);
    el.waveDuration.textContent = formatTime(duration);
    el.waveEnd.textContent = formatTime(duration);
    el.waveMid.textContent = formatTime(duration / 2);
    el.seek.max = String(Math.max(1, Math.round(duration * 10)));
    el.seek.value = String(Math.min(Number(el.seek.max), Math.round(state.playhead * 10)));
    updateButtons();
  }
  function drawWaveform() {
    const canvas = el.waveform;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !state.sourceBuffer) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const width = rect.width, height = rect.height, mid = height / 2;
    ctx.clearRect(0, 0, width, height);
    const channelA = state.sourceBuffer.getChannelData(0);
    const channelB = state.sourceBuffer.numberOfChannels > 1 ? state.sourceBuffer.getChannelData(1) : channelA;
    const columns = Math.max(1, Math.floor(width));
    ctx.fillStyle = '#8685ec';
    const bucket = Math.max(1, Math.floor(channelA.length / columns));
    for (let x = 0; x < columns; x++) {
      const from = x * bucket, to = Math.min(channelA.length, from + bucket);
      let peak = 0;
      for (let i = from; i < to; i += Math.max(1, Math.floor(bucket / 50))) peak = Math.max(peak, Math.abs(channelA[i]), Math.abs(channelB[i]));
      const h = Math.max(2, peak * mid * .92);
      ctx.globalAlpha = .42 + Math.min(.42, peak * .42);
      ctx.fillRect(x, mid - h, 1, h * 2);
    }
    ctx.globalAlpha = 1;
    el.waveEmpty.classList.add('hidden');
  }
  function setSourceProgress(percent, label) {
    $('sourceProgressWrap').classList.remove('hidden');
    $('sourceProgress').style.width = `${percent}%`;
    $('sourceProgressLabel').textContent = label;
  }
  async function importSource(file) {
    if (!file) return;
    stopPlayback();
    setSourceProgress(15, '正在解码音频…');
    el.sourceName.textContent = file.name;
    el.sourceDetails.textContent = '正在读取音频…';
    try {
      const ctx = getAudioContext();
      const bytes = await file.arrayBuffer();
      setSourceProgress(55, '正在载入波形…');
      const buffer = await ctx.decodeAudioData(bytes.slice(0));
      state.sourceFile = file;
      state.sourceBuffer = buffer;
      state.duration = buffer.duration;
      const size = file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`;
      el.sourceName.textContent = file.name;
      el.sourceDetails.textContent = `${formatTime(buffer.duration)} · ${size}`;
      el.sourceCard.classList.remove('is-empty');
      el.sourceStatus.textContent = '已载入'; el.sourceStatus.classList.add('ready');
      el.transcriptList.classList.add('hidden'); el.emptyTranscript.classList.remove('hidden');
      el.transcriptMeta.textContent = '导入音频后开始转写';
      state.tokens = []; state.originalTokens = []; state.groups = [];
      state.playhead = 0;
      setSourceProgress(100, '载入完成');
      el.waveEmpty.classList.add('hidden');
      requestAnimationFrame(drawWaveform);
      updateTimelineUI();
      if (state.pendingProject) {
        restoreProjectAfterAudio(state.pendingProject, file);
        state.pendingProject = null;
      }
      setTimeout(() => $('sourceProgressWrap').classList.add('hidden'), 900);
    } catch (err) {
      $('sourceProgressWrap').classList.add('hidden');
      showToast(`无法读取该音频：${err.message || '格式不受支持'}`, 4500);
      el.sourceDetails.textContent = '请尝试 MP3、M4A、WAV 或 AAC 文件';
    }
  }
  async function importMusic(file) {
    if (!file) return;
    try {
      const bytes = await file.arrayBuffer();
      const buffer = await getAudioContext().decodeAudioData(bytes.slice(0));
      state.musicFile = file; state.musicBuffer = buffer;
      el.musicName.textContent = file.name; el.musicDuration.textContent = formatTime(buffer.duration);
      el.musicCard.classList.remove('hidden'); $('musicDrop').classList.add('hidden');
      el.musicEnabled.checked = true;
      $('musicLegend').classList.remove('hidden');
      showToast('背景音乐已添加');
      if (state.playback) startPlaybackFrom(state.playhead);
    } catch (err) { showToast(`无法读取背景音乐：${err.message || '格式不受支持'}`, 4000); }
  }

  function wordsFromResponse(data) {
    const whisperSegments = Array.isArray(data.transcription) ? data.transcription : [];
    if (whisperSegments.length) {
      const localTokens = [];
      whisperSegments.forEach((segment, group) => {
        const segmentTokens = Array.isArray(segment.tokens) ? segment.tokens : [];
        const usable = segmentTokens.filter(token => {
          const text = String(token.text ?? '').trim();
          return text && !/^\[.*\]$/.test(text) && !/^<.*>$/.test(text);
        });
        if (usable.length) usable.forEach(token => {
          const from = Number(token.offsets?.from), to = Number(token.offsets?.to);
          const text = String(token.text ?? '').replace(/\s+/g, ' ');
          localTokens.push({ index: localTokens.length, uid: `w${localTokens.length}`, text, start: Number.isFinite(from) ? from / 1000 : Number(segment.offsets?.from || 0) / 1000, end: Number.isFinite(to) ? Math.max(from + 30, to) / 1000 : Number(segment.offsets?.to || 100) / 1000, group });
        });
        else if (segment.text) {
          const start = Number(segment.offsets?.from || 0) / 1000, end = Number(segment.offsets?.to || 100) / 1000;
          const parts = splitWords(String(segment.text).trim());
          const span = Math.max(.1, end - start), total = parts.reduce((sum, part) => sum + Math.max(1, [...part].length), 0) || 1;
          let cursor = start;
          parts.forEach(part => { const next = cursor + span * Math.max(1, [...part].length) / total; localTokens.push({ index: localTokens.length, uid: `w${localTokens.length}`, text: part, start: cursor, end: next, group }); cursor = next; });
        }
      });
      if (localTokens.length) return localTokens;
    }
    const segments = Array.isArray(data.segments) ? data.segments : [];
    const apiWords = Array.isArray(data.words) ? data.words : segments.flatMap(s => Array.isArray(s.words) ? s.words : []);
    let tokens = [];
    if (apiWords.length) {
      tokens = apiWords.map((w, index) => {
        const start = Number(w.start), end = Number(w.end);
        const text = String(w.word ?? w.text ?? '').replace(/\s+/g, ' ');
        let group = segments.findIndex(s => Number(s.start) <= (start + end) / 2 && Number(s.end) >= (start + end) / 2);
        if (group < 0) group = Math.floor(index / 16);
        return { index, uid: `w${index}`, text, start: Number.isFinite(start) ? start : 0, end: Number.isFinite(end) ? end : start + .18, group };
      }).filter(t => t.text.trim());
    } else if (segments.length) {
      let index = 0;
      for (let group = 0; group < segments.length; group++) {
        const s = segments[group];
        const text = String(s.text || '').trim();
        const parts = splitWords(text);
        const weights = parts.map(p => Math.max(1, [...p].length));
        const total = weights.reduce((a, b) => a + b, 0) || 1;
        let cursor = Number(s.start) || 0;
        const span = Math.max(.15, (Number(s.end) || cursor + 1) - cursor);
        parts.forEach((part, i) => {
          const next = cursor + span * weights[i] / total;
          tokens.push({ index, uid: `w${index}`, text: part, start: cursor, end: next, group });
          cursor = next; index++;
        });
      }
    } else if (data.text) {
      const parts = splitWords(String(data.text).trim());
      const weights = parts.map(p => Math.max(1, [...p].length));
      const total = weights.reduce((a, b) => a + b, 0) || 1;
      let cursor = 0;
      parts.forEach((part, i) => {
        const next = cursor + state.duration * weights[i] / total;
        tokens.push({ index: i, uid: `w${i}`, text: part, start: cursor, end: next, group: Math.floor(i / 18) });
        cursor = next;
      });
    }
    tokens = tokens.map(t => ({ ...t, start: Math.max(0, Math.min(state.duration, t.start)), end: Math.max(Math.min(state.duration, t.start + .06), Math.min(state.duration, t.end)) }));
    return tokens;
  }
  function splitWords(text) {
    if (typeof Intl.Segmenter === 'function') {
      try { return [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(text)].map(x => x.segment).filter(x => x.trim()); } catch (_) { }
    }
    return text.match(/[\p{L}\p{N}_]+|[^\s]/gu) || [text];
  }
  function audioBufferToWav(buffer) {
    const channels = Math.min(2, buffer.numberOfChannels || 1);
    const frames = buffer.length;
    const bytes = new ArrayBuffer(44 + frames * channels * 2);
    const view = new DataView(bytes);
    const writeText = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    writeText(0, 'RIFF'); view.setUint32(4, 36 + frames * channels * 2, true); writeText(8, 'WAVE'); writeText(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true); writeText(36, 'data'); view.setUint32(40, frames * channels * 2, true);
    const left = buffer.getChannelData(0), right = channels > 1 ? buffer.getChannelData(1) : left;
    let offset = 44;
    for (let i = 0; i < frames; i++) {
      const l = Math.max(-1, Math.min(1, left[i])); view.setInt16(offset, l < 0 ? l * 32768 : l * 32767, true); offset += 2;
      if (channels > 1) { const r = Math.max(-1, Math.min(1, right[i])); view.setInt16(offset, r < 0 ? r * 32768 : r * 32767, true); offset += 2; }
    }
    return new Blob([bytes], { type: 'audio/wav' });
  }
  function applyTranscriptResponse(data) {
    const tokens = wordsFromResponse(data);
    if (!tokens.length) throw new Error('识别服务没有返回带时间戳的文字，请确认模型已经完成识别。');
    state.originalTokens = tokens.map(t => ({ ...t }));
    state.tokens = tokens.map(t => ({ ...t }));
    renderTranscript(); updateTimelineUI();
    el.asrHint.textContent = `识别完成，共 ${tokens.length} 个时间戳词段。拖选文字即可剪辑。`;
    showToast(`识别完成，共 ${tokens.length} 个词段`);
  }
  async function transcribeLocal(buttonText) {
    if (!state.sourceBuffer) return;
    el.asrHint.textContent = '正在本机运行 Whisper small，音频不会上传。首次运行会占用较多 CPU，可能需要几分钟。';
    const form = new FormData();
    const wav = audioBufferToWav(state.sourceBuffer);
    form.append('file', wav, `${safeStem(state.sourceFile.name)}.wav`);
    form.append('fileName', `${safeStem(state.sourceFile.name)}.wav`);
    form.append('language', el.language.value.trim() || 'zh');
    const response = await fetch('/api/transcribe-local', { method: 'POST', body: form });
    let data;
    try { data = await response.json(); } catch (_) { throw new Error(`本地 Whisper 返回了无法读取的响应（HTTP ${response.status}）`); }
    if (!response.ok) throw new Error(data.error || `本地识别失败（HTTP ${response.status}）`);
    applyTranscriptResponse(data);
  }
  async function transcribeRemote(buttonText) {
    const endpoint = el.endpoint.value.trim();
    if (!endpoint) { el.settings.showModal(); el.endpoint.focus(); throw new Error('请先设置在线转写 API 地址'); }
    if (!/^https?:\/\//i.test(endpoint)) throw new Error('请输入以 http:// 或 https:// 开头的转写 API 地址');
    el.asrHint.textContent = '录音正在发送到所设在线服务，识别需要一些时间。';
    const form = new FormData();
    form.append('file', state.sourceFile, state.sourceFile.name); form.append('fileName', state.sourceFile.name);
    form.append('remoteUrl', endpoint); form.append('model', el.model.value.trim() || 'whisper-1');
    form.append('apiKey', el.key.value.trim()); form.append('language', el.language.value.trim());
    const response = await fetch('/api/transcribe', { method: 'POST', body: form });
    let data;
    try { data = await response.json(); } catch (_) { throw new Error(`服务返回了无法读取的响应（HTTP ${response.status}）`); }
    if (!response.ok) throw new Error(data.error || `识别失败（HTTP ${response.status}）`);
    applyTranscriptResponse(data);
  }
  async function transcribe() {
    if (!state.sourceFile) return;
    const buttonText = el.transcribe.querySelector('span');
    el.transcribe.disabled = true; buttonText.textContent = '识别中…'; el.asrHint.classList.add('working');
    try {
      if ((el.mode?.value || 'local') === 'local') await transcribeLocal(buttonText);
      else await transcribeRemote(buttonText);
    } catch (err) {
      el.asrHint.textContent = err.message || '识别失败，请检查设置。'; showToast(err.message || '语音识别失败', 6000);
    } finally {
      el.transcribe.disabled = !state.sourceBuffer; buttonText.textContent = '开始识别'; el.asrHint.classList.remove('working');
    }
  }
  function renderTranscript() {
    el.transcriptList.replaceChildren();
    if (!state.tokens.length) {
      el.transcriptList.classList.add('hidden'); el.emptyTranscript.classList.remove('hidden');
      el.transcriptMeta.textContent = '没有保留的文字';
      updateButtons(); return;
    }
    const groups = new Map();
    for (const t of state.tokens) {
      const key = t.group ?? Math.floor(t.index / 16);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    for (const group of groups.values()) {
      const block = document.createElement('article'); block.className = 'transcript-block';
      const time = document.createElement('div'); time.className = 'block-time'; time.textContent = formatTime(group[0].start);
      const text = document.createElement('div'); text.className = 'block-text'; text.setAttribute('aria-label', '转写文字');
      group.forEach((token, i) => {
        const span = document.createElement('span'); span.className = 'word'; span.dataset.uid = token.uid; span.textContent = token.text;
        text.appendChild(span);
        if (i < group.length - 1 && !/\s$/.test(token.text) && !/^\s|^[，。！？；：、,.!?;:]/.test(group[i + 1].text)) text.appendChild(document.createTextNode(' '));
      });
      block.append(time, text); el.transcriptList.appendChild(block);
    }
    el.transcriptList.classList.remove('hidden'); el.emptyTranscript.classList.add('hidden');
    el.transcriptMeta.textContent = `${state.tokens.length} 个词段 · 选中文字后删除`;
    updateButtons();
  }
  function getSelectedIds() {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || selection.isCollapsed) return [];
    const range = selection.getRangeAt(0);
    if (!el.transcriptList.contains(range.commonAncestorContainer)) return [];
    return [...el.transcriptList.querySelectorAll('.word')].filter(node => {
      try { return range.intersectsNode(node); } catch (_) { return false; }
    }).map(node => node.dataset.uid);
  }
  function removeSelected() {
    const ids = new Set(getSelectedIds());
    if (!ids.size) { showToast('先在识别文本中拖选要剪掉的内容'); return; }
    const count = ids.size;
    state.tokens = state.tokens.filter(t => !ids.has(t.uid));
    window.getSelection()?.removeAllRanges();
    renderTranscript(); updateTimelineUI();
    showToast(`已剪掉 ${count} 个词段`);
  }
  function restoreTranscript() {
    if (!state.originalTokens.length) return;
    state.tokens = state.originalTokens.map(t => ({ ...t }));
    renderTranscript(); updateTimelineUI(); showToast('已恢复原始转写');
  }

  function stopPlayback() {
    if (!state.playback) return;
    const playback = state.playback; state.playback = null;
    cancelAnimationFrame(playback.frame);
    for (const source of playback.sources) { try { source.stop(); } catch (_) { } }
    try { playback.music?.stop(); } catch (_) { }
    el.playIcon.innerHTML = '<path d="m8 5 11 7-11 7z"/>';
    el.wavehead.classList.add('hidden');
  }
  function musicEnvelope(time, duration, fadeIn, fadeOut) {
    let factor = 1;
    if (fadeIn > 0) factor = Math.min(factor, Math.max(0, time / fadeIn));
    if (fadeOut > 0) factor = Math.min(factor, Math.max(0, (duration - time) / fadeOut));
    return Math.max(0, Math.min(1, factor));
  }
  async function startPlaybackFrom(offset = 0) {
    if (!state.sourceBuffer) return;
    stopPlayback();
    const ctx = getAudioContext(); await ctx.resume();
    const timeline = buildTimeline();
    const total = timeline.length ? timeline[timeline.length - 1].outEnd : state.duration;
    const playingTimeline = timeline.length ? timeline : [{ start: 0, end: state.duration, outStart: 0, outEnd: state.duration }];
    offset = Math.max(0, Math.min(total, offset));
    const startedAt = ctx.currentTime;
    const sources = [];
    for (const clip of playingTimeline) {
      if (clip.outEnd <= offset) continue;
      const clipOffset = Math.max(0, offset - clip.outStart);
      const sourceStart = clip.start + clipOffset;
      const source = ctx.createBufferSource(); source.buffer = state.sourceBuffer; source.playbackRate.value = state.speed; source.connect(ctx.destination);
      const delay = Math.max(0, clip.outStart - offset) / state.speed;
      const duration = clip.end - sourceStart;
      if (duration > 0.015) { source.start(startedAt + delay, sourceStart, duration); sources.push(source); }
    }
    let music = null;
    if (state.musicBuffer && el.musicEnabled.checked && Number(el.musicVolume.value) > 0) {
      music = ctx.createBufferSource(); music.buffer = state.musicBuffer; music.loop = el.musicLoop.checked; music.playbackRate.value = state.speed;
      const gain = ctx.createGain(); const volume = Number(el.musicVolume.value) / 100;
      const fadeIn = Math.max(0, Number(el.fadeIn.value) || 0), fadeOut = Math.max(0, Number(el.fadeOut.value) || 0);
      gain.gain.setValueAtTime(volume * musicEnvelope(offset, total, fadeIn, fadeOut), startedAt);
      for (const boundary of [fadeIn, total - fadeOut, total]) {
        if (boundary > offset && boundary < total) gain.gain.linearRampToValueAtTime(volume * musicEnvelope(boundary, total, fadeIn, fadeOut), startedAt + (boundary - offset) / state.speed);
      }
      music.connect(gain).connect(ctx.destination);
      const musicOffset = state.musicBuffer.duration ? (offset * state.speed) % state.musicBuffer.duration : 0;
      const playable = Math.max(.02, Math.min(total - offset, state.musicBuffer.duration - musicOffset));
      if (el.musicLoop.checked) music.start(startedAt, musicOffset);
      else music.start(startedAt, musicOffset, playable);
      music.stop(startedAt + (el.musicLoop.checked ? total - offset : playable) / state.speed + .1);
    }
    const playback = { sources, music, startedAt, offset, total, frame: 0 };
    state.playback = playback;
    el.playIcon.innerHTML = '<path d="M7 5h4v14H7zm7 0h4v14h-4z"/>';
    el.wavehead.classList.remove('hidden');
    const tick = () => {
      if (state.playback !== playback) return;
      const current = Math.min(total, offset + (ctx.currentTime - startedAt) * state.speed);
      state.playhead = current;
      el.currentTime.textContent = formatTime(current);
      el.seek.value = String(Math.round(current * 10));
      el.wavehead.style.left = `${Math.min(100, total ? current / total * 100 : 0)}%`;
      if (current >= total - .01) { stopPlayback(); state.playhead = 0; el.currentTime.textContent = '00:00'; el.seek.value = '0'; return; }
      playback.frame = requestAnimationFrame(tick);
    };
    playback.frame = requestAnimationFrame(tick);
  }
  function togglePlayback() {
    if (state.playback) { stopPlayback(); return; }
    const total = buildTimeline();
    if (state.playhead >= (total.length ? total[total.length - 1].outEnd : state.duration) - .1) state.playhead = 0;
    startPlaybackFrom(state.playhead);
  }

  async function exportWav() {
    if (!state.sourceBuffer || !state.tokens.length) return;
    const timeline = buildTimeline();
    const duration = timeline.length ? timeline[timeline.length - 1].outEnd : 0;
    if (!(duration > 0)) { showToast('没有可导出的音频片段'); return; }
    const sampleRate = state.sourceBuffer.sampleRate;
    const channels = 2;
    const frames = Math.ceil(duration * sampleRate);
    const dataBytes = frames * channels * 2;
    if (dataBytes > 0xffffffff - 44) { showToast('WAV 最大支持约 4 GB，请先拆分较长的节目'); return; }
    if (!window.OfflineAudioContext && !window.webkitOfflineAudioContext) { showToast('当前浏览器不支持音频渲染，请使用最新版 Chrome 或 Edge'); return; }
    state.cancelExport = false;
    el.exportStatus.textContent = '正在按转写文字拼接音频片段…';
    el.exportProgress.style.width = '0%'; el.exportPercent.textContent = '0%';
    el.exportDialog.showModal();
    const header = makeWaveHeader(sampleRate, channels, dataBytes);
    const parts = [header];
    const chunkSeconds = 5;
    try {
      for (let start = 0; start < duration; start += chunkSeconds) {
        if (state.cancelExport) throw new Error('CANCELLED');
        const chunkDuration = Math.min(chunkSeconds, duration - start);
        const rendered = await renderChunk(start, chunkDuration, timeline, sampleRate);
        const left = rendered.getChannelData(0);
        const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
        const pcm = new Int16Array(left.length * 2);
        for (let i = 0, j = 0; i < left.length; i++, j += 2) {
          const l = Math.max(-1, Math.min(1, left[i])); const r = Math.max(-1, Math.min(1, right[i]));
          pcm[j] = l < 0 ? l * 32768 : l * 32767;
          pcm[j + 1] = r < 0 ? r * 32768 : r * 32767;
        }
        parts.push(pcm.buffer);
        const percent = Math.min(100, Math.round((start + chunkDuration) / duration * 100));
        el.exportProgress.style.width = `${percent}%`; el.exportPercent.textContent = `${percent}%`;
        el.exportStatus.textContent = `正在渲染音频片段 ${formatTime(Math.min(duration, start + chunkDuration))} / ${formatTime(duration)}`;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (state.cancelExport) throw new Error('CANCELLED');
      const blob = new Blob(parts, { type: 'audio/wav' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = `${safeStem(el.projectName.value || state.sourceFile.name)}_剪辑.wav`;
      document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      el.exportDialog.close(); showToast('WAV 成片已导出');
    } catch (err) {
      el.exportDialog.close();
      if (err.message !== 'CANCELLED') showToast(`导出失败：${err.message || '渲染出错'}`, 5000);
    }
  }
  async function renderChunk(start, seconds, timeline, sampleRate) {
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const context = new Offline(2, Math.max(1, Math.ceil(seconds * sampleRate)), sampleRate);
    const chunkEnd = start + seconds;
    for (const clip of timeline) {
      const outStart = Math.max(start, clip.outStart);
      const outEnd = Math.min(chunkEnd, clip.outEnd);
      if (outEnd <= outStart) continue;
      const srcStart = clip.start + outStart - clip.outStart;
      const source = context.createBufferSource(); source.buffer = state.sourceBuffer; source.connect(context.destination);
      source.start(outStart - start, srcStart, outEnd - outStart);
    }
    if (state.musicBuffer && el.musicEnabled.checked && Number(el.musicVolume.value) > 0) {
      const source = context.createBufferSource(); source.buffer = state.musicBuffer; source.loop = el.musicLoop.checked;
      const gain = context.createGain(); const volume = Number(el.musicVolume.value) / 100;
      const fadeIn = Math.max(0, Number(el.fadeIn.value) || 0), fadeOut = Math.max(0, Number(el.fadeOut.value) || 0);
      gain.gain.setValueAtTime(volume * musicEnvelope(start, timeline[timeline.length - 1].outEnd, fadeIn, fadeOut), 0);
      const total = timeline[timeline.length - 1].outEnd;
      for (const boundary of [fadeIn, total - fadeOut, total]) if (boundary > start && boundary < chunkEnd) gain.gain.linearRampToValueAtTime(volume * musicEnvelope(boundary, total, fadeIn, fadeOut), boundary - start);
      source.connect(gain).connect(context.destination);
      const offset = thisDuration(state.musicBuffer) ? start % state.musicBuffer.duration : 0;
      if (el.musicLoop.checked) source.start(0, offset);
      else if (offset < state.musicBuffer.duration) source.start(0, offset, Math.min(seconds, state.musicBuffer.duration - offset));
    }
    return context.startRendering();
  }
  function thisDuration(buffer) { return buffer && buffer.duration > 0; }
  function makeWaveHeader(sampleRate, channels, dataSize) {
    const out = new ArrayBuffer(44); const view = new DataView(out);
    const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    text(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); text(8, 'WAVE'); text(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, dataSize, true);
    return out;
  }

  function saveProject() {
    const data = {
      type: 'podcut-project', version: 1, name: el.projectName.value || '未命名播客',
      source: state.sourceFile ? { name: state.sourceFile.name, duration: state.duration } : null,
      originalTokens: state.originalTokens, tokens: state.tokens,
      music: { name: state.musicFile?.name || null, enabled: el.musicEnabled.checked, loop: el.musicLoop.checked, volume: Number(el.musicVolume.value), fadeIn: Number(el.fadeIn.value), fadeOut: Number(el.fadeOut.value) },
      transcription: { mode: el.mode?.value || 'local', endpoint: el.endpoint.value, model: el.model.value, language: el.language.value },
      savedAt: new Date().toISOString()
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `${safeStem(data.name)}.podcut.json`; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    showToast('工程文件已保存；源音频需要重新选择');
  }
  function restoreProjectAfterAudio(project, file) {
    if (!project || project.type !== 'podcut-project') return;
    state.originalTokens = Array.isArray(project.originalTokens) ? project.originalTokens.map(t => ({ ...t })) : [];
    state.tokens = Array.isArray(project.tokens) ? project.tokens.map(t => ({ ...t })) : [];
    state.tokens = state.tokens.filter(t => Number.isFinite(t.start) && Number.isFinite(t.end));
    if (project.source?.name && project.source.name !== file.name) showToast('载入了工程文字；请确认当前主音频与工程中的录音一致', 5000);
    renderTranscript(); updateTimelineUI();
    if (project.music?.name) showToast(`工程中的文字已恢复。请重新添加背景音乐：${project.music.name}`, 5000);
  }
  async function openProject(file) {
    try {
      const project = JSON.parse(await file.text());
      if (project.type !== 'podcut-project') throw new Error('这不是播刻工程文件');
      state.pendingProject = project;
      el.projectName.value = project.name || '未命名播客';
      if (project.transcription) {
        if (el.mode) el.mode.value = project.transcription.mode || 'local';
        el.endpoint.value = project.transcription.endpoint || el.endpoint.value;
        el.model.value = project.transcription.model || el.model.value;
        el.language.value = project.transcription.language || el.language.value;
        el.mode?.dispatchEvent(new Event('change'));
      }
      if (project.music) {
        el.musicEnabled.checked = !!project.music.enabled; el.musicLoop.checked = project.music.loop !== false;
        el.musicVolume.value = String(project.music.volume ?? 12); el.volumeLabel.textContent = `${el.musicVolume.value}%`;
        el.fadeIn.value = project.music.fadeIn ?? 1.5; el.fadeOut.value = project.music.fadeOut ?? 2;
      }
      if (state.sourceBuffer && project.source?.name === state.sourceFile?.name) {
        restoreProjectAfterAudio(project, state.sourceFile); state.pendingProject = null;
      } else if (project.source?.name) {
        el.sourceFile.click(); showToast(`请选择工程的源录音：${project.source.name}`, 5000);
      } else showToast('工程已打开；请导入主音频');
    } catch (err) { showToast(err.message || '工程文件读取失败', 4000); }
  }
  function bindDrop(target, handler) {
    target.addEventListener('dragover', e => { e.preventDefault(); target.classList.add('dragover'); });
    target.addEventListener('dragleave', () => target.classList.remove('dragover'));
    target.addEventListener('drop', e => {
      e.preventDefault(); target.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0]; if (file) handler(file);
    });
  }

  el.sourceFile.addEventListener('change', e => importSource(e.target.files?.[0]));
  el.musicFile.addEventListener('change', e => importMusic(e.target.files?.[0]));
  $('replaceSource').addEventListener('click', () => el.sourceFile.click());
  $('emptyImport').addEventListener('click', () => el.sourceFile.click());
  $('openProject').addEventListener('click', () => $('projectFile').click());
  $('projectFile').addEventListener('change', e => { const file = e.target.files?.[0]; if (file) openProject(file); e.target.value = ''; });
  $('saveProject').addEventListener('click', saveProject);
  el.transcribe.addEventListener('click', transcribe);
  $('asrSettings').addEventListener('click', () => {
    el.settings.showModal();
    if (el.mode) {
      const remote = el.mode.value === 'remote';
      el.endpoint.closest('.field-label').classList.toggle('hidden', !remote);
      el.model.closest('.field-label').classList.toggle('hidden', !remote);
      el.key.closest('.field-label').classList.toggle('hidden', !remote);
    }
  });
  el.mode?.addEventListener('change', () => {
    const remote = el.mode.value === 'remote';
    el.endpoint.closest('.field-label').classList.toggle('hidden', !remote);
    el.model.closest('.field-label').classList.toggle('hidden', !remote);
    el.key.closest('.field-label').classList.toggle('hidden', !remote);
  });
  $('settingsForm').addEventListener('submit', e => {
    if (e.submitter?.id !== 'saveSettings') return;
    try { localStorage.setItem(settingsKey, JSON.stringify({ mode: el.mode?.value || 'local', endpoint: el.endpoint.value.trim(), model: el.model.value.trim(), language: el.language.value.trim() })); } catch (_) { }
    showToast('转写设置已保存');
  });
  $('deleteSelection').addEventListener('mousedown', e => e.preventDefault());
  el.deleteSelection.addEventListener('click', removeSelected);
  el.undoCuts.addEventListener('click', restoreTranscript);
  el.transcriptList.addEventListener('mouseup', () => { el.deleteSelection.disabled = getSelectedIds().length === 0; });
  document.addEventListener('selectionchange', () => { el.deleteSelection.disabled = getSelectedIds().length === 0; });
  document.addEventListener('keydown', e => {
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.target.closest('input,textarea,[contenteditable="true"]') && getSelectedIds().length) {
      e.preventDefault(); removeSelected();
    }
  });
  el.play.addEventListener('click', togglePlayback);
  el.seek.addEventListener('input', () => {
    const position = Number(el.seek.value) / 10; state.playhead = position; el.currentTime.textContent = formatTime(position);
    const timeline = buildTimeline(); const duration = timeline.length ? timeline[timeline.length - 1].outEnd : state.duration;
    el.wavehead.style.left = `${duration ? position / duration * 100 : 0}%`;
  });
  el.seek.addEventListener('change', () => startPlaybackFrom(state.playhead));
  $('speedButton').addEventListener('click', e => {
    state.speed = state.speed === 1 ? 1.25 : state.speed === 1.25 ? 1.5 : state.speed === 1.5 ? 2 : 1;
    e.currentTarget.textContent = `${state.speed.toFixed(1)}×`;
    if (state.playback) startPlaybackFrom(state.playhead);
  });
  el.musicVolume.addEventListener('input', () => { el.volumeLabel.textContent = `${el.musicVolume.value}%`; if (state.playback) startPlaybackFrom(state.playhead); });
  el.musicEnabled.addEventListener('change', () => { if (state.playback) startPlaybackFrom(state.playhead); });
  el.musicLoop.addEventListener('change', () => { if (state.playback) startPlaybackFrom(state.playhead); });
  el.fadeIn.addEventListener('change', () => { if (state.playback) startPlaybackFrom(state.playhead); });
  el.fadeOut.addEventListener('change', () => { if (state.playback) startPlaybackFrom(state.playhead); });
  $('removeMusic').addEventListener('click', () => {
    state.musicFile = null; state.musicBuffer = null; el.musicFile.value = '';
    el.musicCard.classList.add('hidden'); $('musicDrop').classList.remove('hidden'); $('musicLegend').classList.add('hidden');
    if (state.playback) startPlaybackFrom(state.playhead);
  });
  el.export.addEventListener('click', () => { stopPlayback(); exportWav(); });
  $('cancelExport').addEventListener('click', () => { state.cancelExport = true; });
  $('helpButton').addEventListener('click', () => $('helpDialog').showModal());
  bindDrop(el.sourceDrop, importSource); bindDrop(el.musicDrop, importMusic);
  window.addEventListener('resize', () => requestAnimationFrame(drawWaveform));
  if (el.mode) el.mode.dispatchEvent(new Event('change'));
  updateButtons();
})();
