/* Neko AI Web — рушій: сховище, вибір моделі, стрімінг, інтенти, медіа, голос */
(function (N) {
  const U = 'u', L = '(?<![\\p{L}\\p{N}_])', R = '(?![\\p{L}\\p{N}_])';
  const rx = (s, f = 'iu') => new RegExp(s.replace(/<</g, L).replace(/>>/g, R), f);

  /* ---------- сховище ---------- */
  const DEFAULTS = {
    language: 'Українська', character: 'Дружня', mode: 'Спілкування', brain: 'auto', tier: 'mid', uncensored: false,
    voice: true, voiceChat: false, gemini_key: '', gemini_model: 'gemini-2.5-flash', ollama_url: 'http://localhost:11434',
    sd_url: '', user_name: '', idle: true, custom: {}, auto_remember: true,
  };
  const ls = {
    get(k, d) { try { const v = localStorage.getItem('neko.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('neko.' + k, JSON.stringify(v)); } catch { } },
  };
  const S = N.store = {
    cfg() { return Object.assign({}, DEFAULTS, ls.get('cfg', {})); },
    saveCfg(c) { ls.set('cfg', c); },
    chats() { return ls.get('chats', []); },
    saveChats(c) { ls.set('chats', c); },
    memory() { return ls.get('memory', []); },
    saveMemory(m) { ls.set('memory', m); },
    remember(k, v) { const m = S.memory().filter(x => x[0] !== k); m.push([k, v]); S.saveMemory(m.slice(-60)); },
    forget(k) { S.saveMemory(S.memory().filter(x => x[0] !== k)); },
    reminders() { return ls.get('rem', []); },
    saveReminders(r) { ls.set('rem', r); },
  };

  /* ---------- вибір моделі ---------- */
  const CODE_RX = rx('<<(код\\p{L}*|скрипт\\p{L}*|функці\\p{L}*|баг|помилк\\p{L}*|python|javascript|java|c\\+\\+|html|css|sql|regex|code|script|function|bug|алгоритм\\p{L}*|програм\\p{L}*)>>|```|def |#include|console\\.log');
  N.looksLikeCode = (t) => CODE_RX.test(t);
  N.resolve = (cfg, msg, installed) => {
    let role = cfg.brain === 'code' ? 'code' : cfg.brain === 'chat' ? 'chat' : (N.looksLikeCode(msg || '') ? 'code' : 'chat');
    const unc = !!cfg.uncensored;
    let backend = 'ollama';
    if (!unc) {
      if (cfg.brain === 'gemini') backend = cfg.gemini_key ? 'gemini' : 'ollama';
      if (cfg.brain === 'online') backend = 'online';
    } else if (cfg.brain === 'gemini' || cfg.brain === 'online') role = 'chat'; // у режимі без цензури хмара замінюється локальною
    if (backend === 'gemini') return { backend, model: cfg.gemini_model, role: 'chat' };
    if (backend === 'online') return { backend, model: 'openai', role: 'chat' };
    const cat = N.CATALOG[role][cfg.tier] || N.CATALOG[role].mid;
    const custom = (cfg.custom || {})[role + (unc ? '_u' : '')];
    let model = custom || cat[unc ? 2 : 0];
    if (installed && installed.length && !installed.includes(model)) {
      const pool = installed.filter(m => (role === 'code') === /coder/i.test(m));
      const un = pool.filter(m => /abliterat|uncensor/i.test(m));
      const alt = unc ? un[0] : pool.filter(m => !/abliterat|uncensor/i.test(m))[0];
      if (alt) model = alt;
    }
    return { backend, model, role };
  };

  /* ---------- фільтри потоку ---------- */
  N.ThinkFilter = class {
    constructor() { this.buf = ''; this.inThink = false; }
    feed(s) {
      this.buf += s; let out = '';
      for (; ;) {
        if (this.inThink) {
          const i = this.buf.indexOf('</think>');
          if (i < 0) { this.buf = this.buf.slice(-8); return out; }
          this.buf = this.buf.slice(i + 8); this.inThink = false;
        } else {
          const i = this.buf.indexOf('<think>');
          if (i >= 0) { out += this.buf.slice(0, i); this.buf = this.buf.slice(i + 7); this.inThink = true; continue; }
          const keep = Math.min(6, this.buf.length); // можливий початок тегу
          let cut = this.buf.length;
          for (let k = keep; k > 0; k--) if ('<think>'.startsWith(this.buf.slice(-k))) { cut = this.buf.length - k; break; }
          out += this.buf.slice(0, cut); this.buf = this.buf.slice(cut); return out;
        }
      }
    }
    flush() { const o = this.inThink ? '' : this.buf; this.buf = ''; return o; }
  };

  /* ---------- LLM ---------- */
  const trimUrl = (u) => (u || '').replace(/\/+$/, '');
  async function* lines(resp) {
    const rd = resp.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (; ;) {
      const { value, done } = await rd.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) yield l; }
    }
    if (buf.trim()) yield buf.trim();
  }
  N.ollamaTags = async (cfg) => {
    const r = await fetch(trimUrl(cfg.ollama_url) + '/api/tags', { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return ((await r.json()).models || []).map(m => ({ name: m.name, size: m.size }));
  };
  N.ollamaPull = async (cfg, name, onProgress) => {
    const r = await fetch(trimUrl(cfg.ollama_url) + '/api/pull', { method: 'POST', body: JSON.stringify({ name, stream: true }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    for await (const l of lines(r)) {
      const j = JSON.parse(l); if (j.error) throw new Error(j.error);
      onProgress && onProgress(j.total ? j.completed / j.total : null, j.status);
    }
  };
  async function* ollamaStream(cfg, model, messages, temp, signal) {
    const r = await fetch(trimUrl(cfg.ollama_url) + '/api/chat', { method: 'POST', signal, body: JSON.stringify({ model, messages, stream: true, options: { temperature: temp, num_ctx: 4096 } }) });
    if (!r.ok) { let t = ''; try { t = (await r.json()).error; } catch { } throw new Error(t || 'Ollama HTTP ' + r.status); }
    for await (const l of lines(r)) { const j = JSON.parse(l); if (j.error) throw new Error(j.error); if (j.message && j.message.content) yield j.message.content; if (j.done) break; }
  }
  async function* sseStream(url, headers, body, signal) {
    const r = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(body), signal });
    if (!r.ok) { let t = ''; try { t = await r.text(); } catch { } throw new Error(`HTTP ${r.status} ${t.slice(0, 200)}`); }
    for await (const l of lines(r)) {
      if (!l.startsWith('data:')) continue; const d = l.slice(5).trim(); if (d === '[DONE]') return;
      try { const c = JSON.parse(d).choices?.[0]?.delta?.content; if (c) yield c; } catch { }
    }
  }
  N.stream = async function* (cfg, route, messages, temp, signal) {
    const tf = new N.ThinkFilter(); let any = false;
    let g;
    if (route.backend === 'ollama') g = ollamaStream(cfg, route.model, messages, temp, signal);
    else if (route.backend === 'gemini') g = sseStream('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', { Authorization: 'Bearer ' + cfg.gemini_key }, { model: route.model, messages, stream: true, temperature: temp }, signal);
    else g = sseStream('https://text.pollinations.ai/openai', {}, { model: 'openai', messages, stream: true, temperature: temp }, signal);
    for await (const c of g) { const o = tf.feed(c); if (o) { any = true; yield o; } }
    const f = tf.flush(); if (f) { any = true; yield f; }
    if (!any) throw new Error('Модель повернула порожню відповідь');
  };
  N.complete = async (cfg, route, messages, temp = 0.2) => { let s = ''; for await (const c of N.stream(cfg, route, messages, temp)) s += c; return s; };

  N.friendlyError = (e, route, cfg) => {
    const m = String(e && e.message || e);
    if (e && e.name === 'AbortError') return '⏹ Зупинено.';
    if (route.backend === 'ollama') {
      if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return '⚠ Не бачу Ollama на ' + cfg.ollama_url + '. Запусти Ollama і відкрий «⚙ → Підключення» — там інструкція (потрібен дозвіл OLLAMA_ORIGINS).';
      if (/not found|pull/i.test(m)) return '⚠ Модель «' + route.model + '» не встановлена. Відкрий «🧠 Моделі» і натисни «Завантажити».';
    }
    if (route.backend === 'gemini') return '⚠ Gemini: ' + m + '\nПеревір ключ у «⚙ Налаштування».';
    return '⚠ ' + m;
  };

  /* ---------- побудова повідомлень ---------- */
  const IMG = /\[\[img:(.+?)\]\]/g;
  N.stripMedia = (t) => t.replace(IMG, '(показано зображення)').trim();
  N.buildMessages = (cfg, history, route, extraSystem) => {
    const c = Object.assign({}, cfg, { _role: route.role });
    let sys = N.buildSystem(c, S.memory()); if (extraSystem) sys += '\n\n' + extraSystem;
    const hist = history.slice(-14).map(m => ({ role: m.role, content: N.stripMedia(m.content) }));
    if (hist.length && hist[hist.length - 1].role === 'user' && cfg.mode === 'Спілкування') hist[hist.length - 1].content += N.styleReminder(c);
    return [{ role: 'system', content: sys }, ...N.exampleMessages(c), ...hist];
  };

  /* ---------- інтенти ---------- */
  const GEN = '<<(намал\\p{L}*|нарису\\p{L}*|нарисуй|згенеруй\\p{L}*|сгенерируй|створи\\p{L}* (?:зображення|картинк\\p{L}*|малюнок|арт)|draw|paint|generate (?:an? )?(?:image|picture|art)|make (?:an? )?(?:image|picture))>>';
  const FIND = '<<(знайди|найди|покажи|пошукай|find|show|search)>>.{0,40}<<(фото\\p{L}*|картинк\\p{L}*|зображенн\\p{L}*|малюнк\\p{L}*|photos?|pictures?|images?)>>';
  const WEB = '<<(загугли|погугли|пошукай в (?:інтернеті|мережі)|знайди в (?:інтернеті|мережі)|google|search the web|поищи в интернете)>>';
  N.detectIntent = (t) => {
    const s = t.trim();
    if (rx(FIND).test(s)) return { type: 'image_find', query: N.imageQuery(s) };
    if (rx(GEN).test(s) && !N.looksLikeCode(s)) return { type: 'image_gen', query: N.imageQuery(s) };
    if (rx(WEB).test(s)) return { type: 'web', query: s.replace(rx(WEB), '').replace(/^[\s:,\-]+/, '') || s };
    return null;
  };
  N.imageQuery = (t) => {
    let q = t.replace(rx(GEN), ' ').replace(rx('<<(знайди|найди|покажи|пошукай|find|show|search)>>'), ' ')
      .replace(rx('<<(мені|будь ласка|плиз|пожалуйста|please|me|на тему|про|of|a|an)>>', 'giu'), ' ')
      .replace(rx('<<(фото\\p{L}*|картинк\\p{L}*|зображенн\\p{L}*|малюнок|photos?|pictures?|images?)>>', 'giu'), ' ');
    return q.replace(/[\s,.:;!?]+/g, ' ').trim() || t;
  };
  N.pickSize = (t) => rx('<<(широк\\p{L}*|панорам\\p{L}*|пейзаж\\p{L}*|wide|landscape|16:9|шпалер\\p{L}*|wallpaper)>>').test(t) ? [1024, 576]
    : rx('<<(вертикальн\\p{L}*|портрет\\p{L}*|тел[еє]фон\\p{L}*|portrait|9:16|vertical)>>').test(t) ? [576, 1024] : [768, 768];
  N.SELF_DESC = 'anime illustration of a young woman with long black hair, big purple eyes, black cat ears and a long black cat tail, black crop hoodie with pink and black striped sleeves, dark neon background, detailed, high quality';
  N.isSelfie = (t) => rx('<<(себе|себя|свій портрет|твій портрет|селфі|selfie|yourself|твоє фото|своє фото)>>').test(t);

  /* ---------- дії: нагадування, відкриття сайтів, випадковість ---------- */
  const UNITS = [[/^(с|сек|секунд\p{L}*|s|sec\p{L}*)$/iu, 1], [/^(хв|хвилин\p{L}*|мин\p{L}*|m|min\p{L}*)$/iu, 60], [/^(г|год|годин\p{L}*|час\p{L}*|h|hour\p{L}*|hr)$/iu, 3600]];
  const unitSecs = (u) => { for (const [r, s] of UNITS) if (r.test(u)) return s; return 0; };
  N.parseReminder = (t) => {
    const s = t.trim(), now = Date.now();
    if (rx('<<(помодоро|pomodoro)>>').test(s)) return { pomodoro: true, text: 'Помодоро: 25 хв роботи → 5 хв перерви', due: now + 25 * 60e3, after: { due: now + 30 * 60e3, text: 'Перерва закінчилась, повертаємось до роботи!' } };
    if (!rx('<<(нагадай\\p{L}*|нагадуй|remind|таймер\\p{L}*|timer|постав таймер)>>').test(s)) return null;
    let m = s.match(rx('(?:через|за|in)\\s+(\\d+(?:[.,]\\d+)?)\\s*(\\p{L}+)'));
    if (!m) m = s.match(rx('(?:таймер\\p{L}*|timer)(?:\\s+на|\\s+for)?\\s+(\\d+(?:[.,]\\d+)?)\\s*(\\p{L}+)'));
    let text = s.replace(rx('<<(нагадай\\p{L}*|нагадуй|remind me|remind|постав таймер|таймер\\p{L}*|timer)>>', 'giu'), '').trim();
    if (m) {
      const k = unitSecs(m[2]); if (!k) return null;
      const n = parseFloat(m[1].replace(',', '.'));
      text = text.replace(new RegExp('(?:через|за|in|на|for)?\\s*' + m[1] + '\\s*' + m[2], 'iu'), '').replace(rx('^(мені|me|що|to|про)\\s+', 'iu'), '').replace(/^[\s,:-]+|[\s,:-]+$/g, '');
      return { due: now + n * k * 1000, text: text || 'Час вийшов!' };
    }
    m = s.match(rx('(?:о|об|на|at)\\s+(\\d{1,2})[:.](\\d{2})'));
    if (m) {
      const d = new Date(); d.setHours(+m[1], +m[2], 0, 0);
      if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      text = text.replace(m[0], '').replace(rx('^(мені|me|що|to)\\s+', 'iu'), '').replace(/^[\s,:-]+|[\s,:-]+$/g, '');
      return { due: d.getTime(), text: text || 'Нагадування!' };
    }
    return null;
  };
  const SITES = { youtube: 'https://www.youtube.com', ютуб: 'https://www.youtube.com', 'ютубі': 'https://www.youtube.com', google: 'https://www.google.com', гугл: 'https://www.google.com', github: 'https://github.com', гітхаб: 'https://github.com', wikipedia: 'https://uk.wikipedia.org', вікіпедія: 'https://uk.wikipedia.org', twitch: 'https://www.twitch.tv', телеграм: 'https://web.telegram.org', telegram: 'https://web.telegram.org', gmail: 'https://mail.google.com', пошту: 'https://mail.google.com', карти: 'https://maps.google.com', maps: 'https://maps.google.com', netflix: 'https://www.netflix.com', spotify: 'https://open.spotify.com', reddit: 'https://www.reddit.com', 'chatgpt': 'https://chatgpt.com', discord: 'https://discord.com/app', pinterest: 'https://www.pinterest.com' };
  N.parseOpen = (t) => {
    const m = t.match(rx('<<(відкрий|відкрити|запусти|open|launch|открой)>>\\s+(?:сайт\\s+)?([\\p{L}\\p{N}.]+)'));
    if (!m) return null; const k = m[2].toLowerCase();
    return SITES[k] ? { url: SITES[k], name: m[2] } : null;
  };
  N.parseRandom = (t) => {
    if (rx('<<(монет\\p{L}*|coin|орел|решка|орел і решка)>>').test(t) && rx('<<(кинь|підкинь|flip|toss|кидай)>>').test(t)) return Math.random() < .5 ? '🪙 Випав орел!' : '🪙 Випала решка!';
    if (rx('<<(кубик\\p{L}*|dice|die|кістк\\p{L}*)>>').test(t) && rx('<<(кинь|кидай|roll|підкинь)>>').test(t)) {
      const d = t.match(/d(\d+)/i); const n = d ? Math.min(1000, Math.max(2, +d[1])) : 6;
      return `🎲 d${n}: ${1 + Math.floor(Math.random() * n)}`;
    }
    return null;
  };

  /* ---------- пам'ять ---------- */
  N.heuristicMemory = (t) => {
    const out = [], s = t.replace(/\s+/g, ' ');
    let m;
    if ((m = s.match(rx('(?:мене звати|моє ім.я|my name is|меня зовут)\\s+([\\p{L}\'’-]{2,20})')))) out.push(['Ім’я', m[1]]);
    if ((m = s.match(rx('мені\\s+(\\d{1,2})\\s*(?:рок\\p{L}*|років|роки)|i am (\\d{1,2}) years|i\'m (\\d{1,2})')))) out.push(['Вік', m[1] || m[2] || m[3]]);
    if ((m = s.match(rx('я (?:люблю|обожнюю)\\s+([^.!?]{3,80})')))) out.push(['Любить', m[1].split(/,|\s+(?:та|і|й|and)\s+(?:я|i)\s/iu)[0].trim()]);
    if ((m = s.match(rx('i (?:like|love)\\s+([^.,!?]{3,60})')))) out.push(['Любить', m[1].trim()]);
    if ((m = s.match(rx('я (?:працюю|навчаюсь|вчусь)\\s+([^.,!?]{3,60})')))) out.push(['Робота/навчання', m[1].trim()]);
    if ((m = s.match(rx('я (?:живу|мешкаю)\\s+(?:в|у|на)\\s+([\\p{L}\\s-]{2,30})')))) out.push(['Живе', m[1].trim()]);
    return out;
  };
  N.extractMemory = async (cfg, userMsg, route) => {
    const p = [{ role: 'system', content: 'Extract durable personal facts about the USER from the message (name, age, job, hobbies, preferences, pets, location). Reply ONLY with a JSON object {"fact name":"value"} using Ukrainian keys, or {} if none. No explanations.' }, { role: 'user', content: userMsg }];
    const r = await N.complete(cfg, route, p, 0.1); const j = r.match(/\{[\s\S]*\}/); if (!j) return [];
    try { return Object.entries(JSON.parse(j[0])).filter(([k, v]) => typeof v === 'string' && v && k.length < 40 && v.length < 120); } catch { return []; }
  };

  /* ---------- медіа ---------- */
  N.pollinationsUrl = (prompt, w, h) => `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=${w}&height=${h}&seed=${Math.floor(Math.random() * 1e6)}&nologo=true`;
  N.genImage = async (cfg, prompt, w, h) => {
    if (cfg.sd_url) {
      const r = await fetch(trimUrl(cfg.sd_url) + '/sdapi/v1/txt2img', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, width: Math.min(w, 768), height: Math.min(h, 768), steps: 20 }) });
      if (!r.ok) throw new Error('Stable Diffusion HTTP ' + r.status);
      return 'data:image/png;base64,' + (await r.json()).images[0];
    }
    return N.pollinationsUrl(prompt, w, h);
  };
  N.findImages = async (q) => {
    const r = await fetch('https://api.openverse.org/v1/images/?page_size=4&q=' + encodeURIComponent(q));
    if (!r.ok) throw new Error('Openverse HTTP ' + r.status);
    return (await r.json()).results.map(x => x.thumbnail || x.url).filter(Boolean).slice(0, 4);
  };
  N.webSearch = async (q, lang) => {
    const host = lang === 'English' ? 'en' : lang === 'Русский' ? 'ru' : 'uk';
    const u = `https://${host}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=3&prop=extracts|info&inprop=url&exintro=1&explaintext=1&exsentences=4&format=json&origin=*`;
    const r = await fetch(u); if (!r.ok) throw new Error('Wikipedia HTTP ' + r.status);
    const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => a.index - b.index);
    return pages.map(p => ({ title: p.title, url: p.fullurl, text: (p.extract || '').slice(0, 600) }));
  };

  /* ---------- голос ---------- */
  const V = N.voice = { speaking: false, queue: [], cb: {}, voices: [] };
  const loadVoices = () => { V.voices = (window.speechSynthesis ? speechSynthesis.getVoices() : []); };
  if (window.speechSynthesis) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
  V.pick = (cfg) => {
    const code = N.LANGS[cfg.language].code, pre = code.slice(0, 2);
    const cand = V.voices.filter(v => v.lang && v.lang.toLowerCase().startsWith(pre));
    const fem = /polina|поліна|svetlana|светлана|lesya|леся|jenny|aria|samantha|zira|female|жін|natalia|katya|anna|google/i;
    return cand.find(v => fem.test(v.name) && !/male$/i.test(v.name)) || cand[0] || null;
  };
  N.cleanForSpeech = (t) => N.stripMedia(t).replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_#>~|]/g, ' ').replace(/\[(\d+)\]/g, ' ').replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ').replace(/\s+([.,!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
  N.SentenceSplitter = class {
    constructor(min = 25) { this.buf = ''; this.min = min; this.code = false; }
    feed(s) {
      this.buf += s; const out = [];
      for (; ;) {
        const fence = this.buf.indexOf('```');
        if (this.code) {
          if (fence < 0) { this.buf = this.buf.slice(-2); return out; }
          this.buf = this.buf.slice(fence + 3); this.code = false; continue;
        }
        if (fence >= 0) {
          const head = this.buf.slice(0, fence); this.buf = this.buf.slice(fence + 3); this.code = true;
          const rest = this._drain(head, out); if (rest.trim()) out.push(rest.trim()); continue;
        }
        const hold = /`{1,2}$/.exec(this.buf), work = hold ? this.buf.slice(0, hold.index) : this.buf;
        this.buf = this._drain(work, out) + (hold ? hold[0] : ''); return out;
      }
    }
    _drain(text, out) {
      let start = 0; const re = /[.!?…]+["»”)]*\s|\n+/g; let m;
      while ((m = re.exec(text))) { const end = m.index + m[0].length; if (end - start >= this.min) { out.push(text.slice(start, end).trim()); start = end; } }
      return text.slice(start);
    }
    flush() { const o = this.code ? '' : this.buf.replace(/`+$/, '').trim(); this.buf = ''; this.code = false; return o; }
  };
  V.say = (text, cfg, hooks = {}) => {
    const t = N.cleanForSpeech(text); if (!t || !window.speechSynthesis) { hooks.end && hooks.end(); return; }
    const u = new SpeechSynthesisUtterance(t), v = V.pick(cfg), c = N.card(cfg);
    if (v) u.voice = v; u.lang = N.LANGS[cfg.language].code;
    u.rate = Math.max(.6, Math.min(1.6, 1 + c.rate / 100 * 1.2)); u.pitch = Math.max(.5, Math.min(1.8, 1.15 + c.pitch / 100));
    u.onstart = () => { V.speaking = true; hooks.start && hooks.start(); };
    u.onend = u.onerror = () => { V.speaking = speechSynthesis.speaking || speechSynthesis.pending; hooks.end && hooks.end(); };
    speechSynthesis.speak(u);
  };
  V.stop = () => { if (window.speechSynthesis) speechSynthesis.cancel(); V.speaking = false; };
  V.sttSupported = () => !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  V.listen = (cfg, on) => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return null;
    const r = new SR(); r.lang = N.LANGS[cfg.language].code; r.interimResults = true; r.continuous = false;
    r.onresult = (e) => { let s = '', fin = false; for (const x of e.results) { s += x[0].transcript; if (x.isFinal) fin = true; } on.result && on.result(s, fin); };
    r.onerror = (e) => on.error && on.error(e.error); r.onend = () => on.end && on.end(); r.start(); return r;
  };

  /* ---------- сповіщення ---------- */
  N.beep = () => { try { const a = new (window.AudioContext || window.webkitAudioContext)(); [660, 880, 1100].forEach((f, i) => { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = f; o.connect(g); g.connect(a.destination); g.gain.setValueAtTime(.15, a.currentTime + i * .18); g.gain.exponentialRampToValueAtTime(.001, a.currentTime + i * .18 + .16); o.start(a.currentTime + i * .18); o.stop(a.currentTime + i * .18 + .17); }); } catch { } };
})(window.Neko);
