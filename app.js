/* 药理学 · 原文图谱 — offline interaction layer */
(function () {
  'use strict';

  const DATA = window.PHARM_DATA;
  if (!DATA) { document.body.innerHTML = '<p style="padding:40px">未找到 data.js。</p>'; return; }
  const chapters = DATA.chapters;
  const TERMS = DATA.terms || [];
  const TERM_BY_ID = new Map(TERMS.map(t => [t.id, t]));
  const LECTURE = DATA.lecture || { chapters: [] };
  const NOTES = DATA.notes || { pages: [] };
  const LECTURE_BY_ID = new Map();
  for (const lc of LECTURE.chapters) for (const b of lc.blocks) if (b.id) LECTURE_BY_ID.set(b.id, b);
  const PDF_FIRST_PAGE = 22;
  const PDF_LAST_PAGE = DATA.totalPdfPages || 456;
  const chapterById = new Map(chapters.map(c => [c.id, c]));
  const QB = window.PHARM_QUESTIONS || { meta: { total: 0, choice: 0, subjective: 0 }, questions: [] };
  const QUESTIONS = QB.questions || [];
  const ALL_QUOTES = [];
  const quoteById = new Map();
  const HUB_QUOTES = new Map();

  // 考点不是另写的总结：只把教材原文中已有的“命题眼”词找出来并高亮。
  // 词表取自随附《药理学考点小册子》的使用说明：
  // “首选、禁用、最、主要、特征性、解救、拮抗”等。
  const EXAM_RULES = [
    { key: '首选', re: /首选|一线/ },
    { key: '禁用慎用', re: /禁用|忌用|不宜|慎用/ },
    { key: '最', re: /最常见|最严重|最主要|最强|最有效|最安全|最敏感|最好|最突出|最明显|最早|最先|最适宜|最为常用|最常用|最大的|最高|最低|最适/ },
    { key: '特征性', re: /特征性|特有|典型表现/ },
    { key: '解救', re: /解救|抢救|复活|解毒/ },
    { key: '拮抗', re: /拮抗/ },
  ];
  const EXAM_KEYS = EXAM_RULES.map(r => r.key);
  function examFlagsFor(text) {
    return EXAM_RULES.filter(r => r.re.test(text)).map(r => r.key);
  }
  function appendExamMarked(container, text) {
    const pattern = new RegExp(EXAM_RULES.map(r => r.re.source).join('|'), 'g');
    let last = 0, m;
    while ((m = pattern.exec(text)) !== null) {
      if (m.index > last) container.appendChild(document.createTextNode(text.slice(last, m.index)));
      const mark = document.createElement('mark');
      mark.className = 'exam-mark';
      mark.textContent = m[0];
      container.appendChild(mark);
      last = m.index + m[0].length;
      if (m[0].length === 0) pattern.lastIndex++;
    }
    if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
  }

  for (const ch of chapters) {
    ch.hubs.forEach((hub, hi) => {
      const hkey = `hub:${hi}`;
      HUB_QUOTES.set(`${ch.id}|${hkey}`, hub.quotes);
      hub.quotes.forEach((q, qi) => {
        const meta = {
          ...q,
          chapterId: ch.id,
          chapterTitle: ch.title,
          chapterShort: ch.short,
          part: ch.part,
          hubIndex: hi,
          hubKey: hkey,
          hubName: hub.name,
          tone: toneOf(q.tag),
          seq: qi + 1,
          examFlags: examFlagsFor(q.text),
        };
        ALL_QUOTES.push(meta);
        quoteById.set(q.id, meta);
      });
    });
  }
  const quoteByQid = new Map(ALL_QUOTES.map(q => [q.qid || q.id, q]));
  const TOTAL_QUOTES = ALL_QUOTES.length;
  const TOTAL_HUBS = chapters.reduce((n, c) => n + c.hubs.length, 0);
  const parts = [];
  for (const ch of chapters) {
    let p = parts.find(p => p.title === ch.part);
    if (!p) { p = { title: ch.part, chapters: [] }; parts.push(p); }
    p.chapters.push(ch);
  }
  parts.forEach((p, i) => {
    p.index = i + 1;
    const m = p.title.match(/^第([一二三四五六七八九十]+)篇\s*(.*)$/);
    p.no = m ? `第${m[1]}篇` : p.title;
    p.name = m ? m[2] : p.title;
    p.chapters.forEach(c => { c.partNo = p.no; c.partName = p.name; });
  });

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const pad2 = n => String(n).padStart(2, '0');
  const STORE_KEY = 'pharm-origin-atlas-v1';

  function loadStored() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  const stored = loadStored();
  const state = {
    view: 'graph',
    chapterId: chapterById.has(stored.lastChapter) ? stored.lastChapter : 'ch08',
    selected: null,
    cloze: false,
    revealed: new Set(),
    pendingSelect: null,
    currentChapter: null,
    edgeList: [],
    nodeMap: new Map(),
    graphLaidOut: false,
    mastered: new Set(Array.isArray(stored.mastered) ? stored.mastered.filter(id => chapterById.has(id)) : []),
    known: new Set(Array.isArray(stored.known) ? stored.known.filter(id => ALL_QUOTES.some(q => q.id === id)) : []),
    openParts: new Set(),
    practiceScope: stored.practiceScope === 'all' || chapterById.has(stored.practiceScope) ? stored.practiceScope : 'all',
    practiceDeck: [],
    practicePos: 0,
    practiceFlipped: false,
    examFilter: 'all',
    termFilter: 'all',
    termCloze: false,
    termFocus: null,
    lectureRedOnly: false,
    lectureFocus: null,
    lectureSource: 'red',
    notesFocus: null,
    quizType: 'all',
    quizChapter: 'all',
    quizHub: 'all',
    quizQuery: '',
    quizPage: 1,
    quizFiltered: [],
    quizRevealed: new Set(),
    quizPicked: new Map(),
    quizDraft: new Map(),
    pageContext: null,
    toastTimer: null,
  };

  function saveStored() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        lastChapter: state.chapterId,
        mastered: [...state.mastered],
        known: [...state.known],
        practiceScope: state.practiceScope,
      }));
    } catch (_) { /* file:// may disable storage; the UI still works for this session */ }
  }

  function toneOf(tag) {
    const t = tag || '';
    if (/体内过程|药动|吸收|分布|排泄/.test(t)) return 'process';
    if (/^药理作用|^抗菌作用|^抗真菌作用|^抗病毒作用|^抗肿瘤作用|机制/.test(t)) return 'effect';
    if (/不良反应|不良|禁忌|注意|过敏|中毒|停药|相互作用|红人|赫氏|变态反应|慎用/.test(t)) return 'caution';
    if (/临床应用|应用|用途/.test(t)) return 'use';
    return 'neutral';
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function icon(name, cls = 'icon') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', cls);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.appendChild(use);
    return svg;
  }
  function starsEl(ch, cls = 'stars') {
    const s = el('span', `${cls}${ch.starCount === 0 ? ' is-low' : ''}`, ch.stars);
    s.setAttribute('aria-label', `考点星级：${ch.stars}`);
    return s;
  }
  function showToast(text) {
    const toast = $('#toast');
    toast.textContent = text;
    toast.classList.add('is-show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.remove('is-show'), 2200);
  }
  function openModal(id) {
    $$('.modal-layer').forEach(m => { m.hidden = true; });
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add('modal-open');
  }
  function closeModals() {
    $$('.modal-layer').forEach(m => { m.hidden = true; });
    document.body.classList.remove('modal-open');
    closeRail();
  }
  function anyModalOpen() { return $$('.modal-layer').some(m => !m.hidden); }
  function openRail() { document.body.classList.add('rail-open'); $('#chapterRail').classList.add('is-open'); }
  function closeRail() { document.body.classList.remove('rail-open'); $('#chapterRail').classList.remove('is-open'); }

  // ---------- Progress / index / rail ----------
  function updateProgressUI() {
    const n = state.mastered.size;
    $('#topMastered').textContent = n;
    $('#railProgressText').textContent = `${n} / ${chapters.length}`;
    $('#railProgressBar').style.width = `${(n / chapters.length * 100).toFixed(2)}%`;
    if ($('#viewIndex').classList.contains('is-active')) renderIndex();
  }

  function renderTree() {
    const activeCh = chapterById.get(state.chapterId);
    if (activeCh) state.openParts.add(activeCh.part);
    const tree = $('#chapterTree');
    const scrollTop = tree.scrollTop;
    tree.innerHTML = '';
    for (const p of parts) {
      const wrap = el('div', 'tree-part' + (state.openParts.has(p.title) ? ' is-open' : ''));
      const head = el('button', 'tree-part-head');
      head.type = 'button';
      head.setAttribute('aria-expanded', state.openParts.has(p.title) ? 'true' : 'false');
      const no = el('span', 'part-no', p.no);
      const name = el('span', 'part-name', p.name);
      const chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      chev.setAttribute('class', 'part-chevron'); chev.setAttribute('viewBox', '0 0 24 24'); chev.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'm6 9 6 6 6-6'); chev.appendChild(path);
      head.append(no, name, chev);
      head.addEventListener('click', () => {
        if (state.openParts.has(p.title)) state.openParts.delete(p.title); else state.openParts.add(p.title);
        renderTree();
      });
      const list = el('div', 'tree-chapters');
      for (const ch of p.chapters) {
        const b = el('button', 'tree-chapter' + (state.view === 'graph' && ch.id === state.chapterId ? ' is-active' : ''));
        b.type = 'button'; b.dataset.chapter = ch.id;
        b.append(el('span', 'tree-ch-num', pad2(ch.num)), el('span', 'tree-ch-title', ch.short), el('span', 'tree-ch-mark', ch.stars));
        if (state.mastered.has(ch.id)) b.append(icon('check', 'tree-ch-earned'));
        b.addEventListener('click', () => { closeRail(); go('graph', { chapterId: ch.id }); });
        list.appendChild(b);
      }
      wrap.append(head, list); tree.appendChild(wrap);
    }
    tree.scrollTop = scrollTop;
  }

  function renderIndex() {
    const holder = $('#indexParts');
    if (!holder) return;
    holder.innerHTML = '';
    for (const p of parts) {
      const wrap = el('section', 'index-part');
      const head = el('div', 'index-part-head');
      head.append(el('span', 'index-part-no', p.no), el('h2', '', p.name));
      const count = p.chapters.length;
      const masteredInPart = p.chapters.filter(c => state.mastered.has(c.id)).length;
      head.append(el('span', 'index-part-count', `${count}章 · 已掌握 ${masteredInPart}`));
      const grid = el('div', 'index-grid');
      for (const ch of p.chapters) {
        const b = el('button', 'index-card' + (state.mastered.has(ch.id) ? ' is-mastered' : '') + (state.chapterId === ch.id ? ' is-active' : ''));
        b.type = 'button'; b.dataset.indexChapter = ch.id;
        const top = el('span', 'index-card-top');
        top.append(el('span', 'index-card-num', `第${pad2(ch.num)}章`), starsEl(ch));
        const title = el('h3', 'index-card-title', ch.short);
        const meta = el('span', 'index-card-meta');
        meta.append(el('b', '', String(ch.hubs.length)), document.createTextNode(' 个节点 · '), el('b', '', String(ch.quoteCount)), document.createTextNode(' 条原文'));
        b.append(top, title, meta);
        b.addEventListener('click', () => go('graph', { chapterId: ch.id }));
        grid.appendChild(b);
      }
      wrap.append(head, grid); holder.appendChild(wrap);
    }
    $('#indexChapterCount').textContent = chapters.length;
    $('#indexHubCount').textContent = TOTAL_HUBS;
    $('#indexQuoteCount').textContent = TOTAL_QUOTES;
    $('#indexMasteredCount').textContent = state.mastered.size;
  }

  // ---------- Exam signals view ----------
  function renderExam() {
    const flagged = ALL_QUOTES.filter(q => q.examFlags.length);
    $('#examCount').textContent = flagged.length;
    const filters = $('#examFilters'); filters.innerHTML = '';
    const counts = { all: flagged.length };
    EXAM_KEYS.forEach(k => { counts[k] = flagged.filter(q => q.examFlags.includes(k)).length; });
    const filterDefs = [{ key: 'all', label: '全部命题眼' }, ...EXAM_KEYS.map(k => ({ key: k, label: k }))];
    filterDefs.forEach(def => {
      if (def.key !== 'all' && !counts[def.key]) return;
      const b = el('button', 'exam-filter' + (state.examFilter === def.key ? ' is-active' : ''));
      b.type = 'button'; b.dataset.examFilter = def.key;
      b.append(document.createTextNode(def.label + ' '), el('b', '', String(counts[def.key])));
      b.addEventListener('click', () => { state.examFilter = def.key; renderExam(); });
      filters.appendChild(b);
    });
    if (state.examFilter !== 'all' && !counts[state.examFilter]) state.examFilter = 'all';
    const list = state.examFilter === 'all' ? flagged : flagged.filter(q => q.examFlags.includes(state.examFilter));
    const holder = $('#examList'); holder.innerHTML = '';
    for (const q of list) {
      const ch = chapterById.get(q.chapterId);
      const card = el('article', 'exam-card');
      const head = el('div', 'exam-card-head');
      head.append(el('span', 'exam-card-chapter', `第${pad2(ch.num)}章 ${ch.short}`), el('span', 'exam-card-sep', '/'), el('span', 'exam-card-hub', q.hubName));
      const flags = el('span', 'exam-card-flags');
      q.examFlags.forEach(flag => flags.append(el('span', '', flag)));
      head.append(flags);
      const txt = el('p', 'exam-card-text'); appendExamMarked(txt, q.text);
      const foot = el('div', 'exam-card-foot');
      const locate = el('button', 'exam-locate', '在图谱中定位 →'); locate.type = 'button';
      locate.addEventListener('click', () => go('graph', { chapterId: q.chapterId, selection: `leaf:${q.id}` }));
      const page = el('button', 'page-link'); page.type = 'button'; page.append(icon('page'), document.createTextNode(`教材 p.${q.book_page} · 看原页`));
      page.addEventListener('click', () => openPageModal(q.pdf_page, q.id));
      foot.append(locate, page);
      card.append(head, txt, foot);
      holder.appendChild(card);
    }
    if (!list.length) holder.append(el('p', 'exam-empty', '这个筛选下暂无条目。'));
  }

  // ---------- Glossary / 名词解释 ----------
  function renderTerms() {
    const panel = $('.terms-panel');
    const categories = [];
    TERMS.forEach(t => { if (!categories.includes(t.category)) categories.push(t.category); });
    if (state.termFilter !== 'all' && !categories.includes(state.termFilter)) state.termFilter = 'all';
    const chosen = state.termFilter === 'all' ? TERMS : TERMS.filter(t => t.category === state.termFilter);
    $('#termCount').textContent = String(TERMS.length);
    const filters = $('#termsFilters'); filters.innerHTML = '';
    const defs = [{ key: 'all', label: '全部术语' }, ...categories.map(c => ({ key: c, label: c }))];
    for (const d of defs) {
      const count = d.key === 'all' ? TERMS.length : TERMS.filter(t => t.category === d.key).length;
      const b = el('button', 'term-filter' + (state.termFilter === d.key ? ' is-active' : ''));
      b.type = 'button'; b.dataset.termFilter = d.key;
      b.append(document.createTextNode(d.label + ' '), el('b', '', String(count)));
      b.addEventListener('click', () => { state.termFilter = d.key; renderTerms(); });
      filters.appendChild(b);
    }
    const cloze = $('#termClozeToggle');
    cloze.setAttribute('aria-pressed', state.termCloze ? 'true' : 'false');
    cloze.querySelector('use').setAttribute('href', state.termCloze ? '#i-eye' : '#i-eye-off');
    cloze.querySelector('span').textContent = state.termCloze ? '显示全部释义' : '遮住释义';
    panel.classList.toggle('is-cloze', state.termCloze);
    const holder = $('#termsList'); holder.innerHTML = '';
    for (const t of chosen) {
      const idx = TERMS.indexOf(t) + 1;
      const card = el('article', 'term-card' + (state.termCloze ? ' is-term-cloze' : ''));
      card.id = `term-card-${t.id}`; card.dataset.termId = t.id;
      const head = el('header', 'term-head');
      head.append(el('span', 'term-num', pad2(idx)), el('h3', '', t.term), el('span', 'term-cat', t.category));
      const def = el('button', 'term-definition'); def.type = 'button'; def.setAttribute('aria-label', `释义：${t.term}`);
      appendExamMarked(def, t.text);
      def.addEventListener('click', () => { if (state.termCloze) card.classList.toggle('is-revealed'); });
      const foot = el('footer', 'term-source-line');
      const src = el('span', 'term-source');
      src.append(document.createTextNode(`第${pad2(t.chapterNum)}章 ${t.chapterShort} · 教材 `), el('b', '', t.bookPageLabel || `p.${t.book_page}`));
      const actions = el('span', 'term-actions');
      const goBtn = el('button', 'term-graph', '去本章图谱 →'); goBtn.type = 'button';
      goBtn.addEventListener('click', () => go('graph', { chapterId: t.chapterId }));
      (t.pdf_pages || [t.pdf_page]).forEach(pnum => {
        const pg = el('button', 'page-link'); pg.type = 'button';
        const label = (t.pdf_pages || []).length > 1 ? `p.${pnum - 21} 原页` : '看原页';
        pg.append(icon('page'), document.createTextNode(label));
        pg.addEventListener('click', () => openPageModal(pnum, t.id));
        actions.append(pg);
      });
      foot.append(src, actions);
      card.append(head, def, foot);
      holder.appendChild(card);
    }
    if (!holder.children.length) holder.append(el('p', 'exam-empty', '这个筛选下暂无术语。'));
    if (state.termFocus) {
      const target = document.getElementById(`term-card-${state.termFocus}`);
      state.termFocus = null;
      if (target) requestAnimationFrame(() => { target.classList.add('is-term-focus'); target.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => target.classList.remove('is-term-focus'), 1800); });
    }
  }

  // ---------- Final two classes: red-letter textbook excerpts ----------
  function appendRedRanges(target, text, ranges) {
    let pos = 0;
    for (const [start, end] of ranges || []) {
      if (start > pos) target.appendChild(document.createTextNode(text.slice(pos, start)));
      const s = el('span', 'lec-red', text.slice(start, end));
      target.appendChild(s);
      pos = end;
    }
    if (pos < text.length) target.appendChild(document.createTextNode(text.slice(pos)));
  }

  function lecturePagesLabel(pages) {
    if (!pages || !pages.length) return '';
    if (pages.length === 1) return `p.${pages[0]}`;
    if (pages.length === 2 && pages[1] === pages[0] + 1) return `p.${pages[0]}–${pages[1]}`;
    return pages.map(p => `p.${p}`).join('、');
  }

  function renderLecture() {
    const list = $('#lectureList');
    const openIds = new Set($$('#lectureList details[open]').map(d => d.dataset.lecChapter));
    list.innerHTML = '';
    let paragraphTotal = 0;
    LECTURE.chapters.forEach((lc, ci) => {
      const details = el('details', 'lec-chapter'); details.dataset.lecChapter = lc.id;
      const paras = lc.blocks.filter(b => b.kind === 'p'); paragraphTotal += paras.length;
      const summary = el('summary');
      const onlyChapter = lc.chapterLabel.match(/^第[^章]+章/)[0];
      const badge = el('span', 'lec-chapter-no', onlyChapter);
      summary.append(badge, el('span', 'lec-chapter-title', lc.title), el('span', 'lec-chapter-meta', `${paras.length} 段教材原文`));
      const body = el('div', 'lec-body');
      for (const b of lc.blocks) {
        if (b.kind === 'h') {
          const h = el('h3', 'lec-heading'); appendRedRanges(h, b.text, b.red);
          if (b.pdf_pages && b.pdf_pages.length) {
            const hp = el('button', 'page-link lec-heading-link'); hp.type = 'button';
            hp.append(icon('page'), document.createTextNode(`p.${b.pages[0]}`));
            hp.title = `打开本标题所在教材 ${lecturePagesLabel(b.pages)} 并高亮`;
            hp.addEventListener('click', () => openPageModal(b.pdf_page, b.id));
            h.appendChild(hp);
          }
          body.appendChild(h);
        } else {
          const p = el('div', 'lec-para' + (b.red && b.red.length ? ' has-red' : ''));
          p.id = b.id; p.dataset.lecBlock = b.id;
          appendRedRanges(p, b.text, b.red);
          if (b.pdf_pages && b.pdf_pages.length) {
            const foot = el('div', 'lec-para-foot');
            foot.append(el('span', 'lec-pages-label', '教材原页'));
            const pg = el('button', 'page-link'); pg.type = 'button';
            pg.append(icon('page'), document.createTextNode(lecturePagesLabel(b.pages)));
            pg.title = `打开教材 ${lecturePagesLabel(b.pages)} 的原页`;
            pg.addEventListener('click', () => openPageModal(b.pdf_page, b.id));
            foot.appendChild(pg); p.appendChild(foot);
          }
          body.appendChild(p);
        }
      }
      if (ci === 0 || openIds.has(lc.id)) details.open = true;
      details.append(summary, body);
      list.appendChild(details);
    });
    $('#lectureChapterCount').textContent = String(LECTURE.chapters.length);
    $('#lectureBlockCount').textContent = String(paragraphTotal || LECTURE.paragraphBlocks || 0);
    $('#notesPageCount').textContent = String(NOTES.pages.length);
    list.classList.toggle('is-red-only', !!state.lectureRedOnly);
    renderNotes();
    applyLectureSource();
    if (state.lectureFocus) {
      const id = state.lectureFocus; state.lectureFocus = null;
      const target = document.getElementById(id);
      if (target) {
        const det = target.closest('details'); if (det) det.open = true;
        requestAnimationFrame(() => { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); target.classList.add('is-lec-focus'); setTimeout(() => target.classList.remove('is-lec-focus'), 2000); });
      }
    }
  }

  function renderNotes() {
    const list = $('#notesList'); if (!list) return;
    const openPages = new Set($$('#notesList details[open]').map(d => d.dataset.notesPage));
    list.innerHTML = '';
    NOTES.pages.forEach((np, i) => {
      const details = el('details', 'lec-chapter notes-page'); details.dataset.notesPage = String(np.page);
      const summary = el('summary');
      const no = el('span', 'notes-page-no', `笔记 p.${np.page}`);
      summary.append(no, el('span', 'notes-page-title', `笔记总结 · 第 ${np.page} 页`), el('span', 'lec-chapter-meta', `${np.text.length} 字`));
      const body = el('div', 'notes-page-body');
      const text = el('p', 'notes-page-text', np.text);
      body.append(text);
      details.append(summary, body);
      if (openPages.has(String(np.page)) || (!openPages.size && i === 0)) details.open = true;
      list.appendChild(details);
    });
    if (state.notesFocus) {
      const pno = String(state.notesFocus); state.notesFocus = null;
      const target = list.querySelector(`details[data-notes-page="${pno}"]`);
      if (target) {
        target.open = true;
        requestAnimationFrame(() => target.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      }
    }
  }

  function applyLectureSource() {
    const src = state.lectureSource === 'notes' ? 'notes' : 'red';
    state.lectureSource = src;
    $$('.lec-source-tab').forEach(b => b.classList.toggle('is-active', b.dataset.lectureSource === src));
    const rp = $('#lecturePanel'), np = $('#notesPanel');
    if (rp) rp.hidden = src !== 'red';
    if (np) np.hidden = src !== 'notes';
  }

  // ---------- Graph ----------
  function updateChapterHead(ch) {
    $('#chapterPart').textContent = ch.part;
    $('#chapterNo').textContent = `第${pad2(ch.num)}章`;
    $('#chapterTitle').textContent = ch.short;
    const st = $('#chapterStars'); st.textContent = ch.stars; st.className = 'stars' + (ch.starCount === 0 ? ' is-low' : ''); st.setAttribute('aria-label', `考点星级：${ch.stars}`);
    $('#chapterSub').textContent = `教材 p.${ch.bookStart}–${ch.bookEnd} · ${ch.hubs.length} 个节点 · ${ch.quoteCount} 条原文摘录`;
    const btn = $('#masteredBtn');
    const yes = state.mastered.has(ch.id);
    btn.setAttribute('aria-pressed', yes ? 'true' : 'false');
    btn.querySelector('span').textContent = yes ? '已掌握本章' : '标记本章已掌握';
    const prev = chapters[ch.num - 2], next = chapters[ch.num];
    const pBtn = $('#prevChapter'), nBtn = $('#nextChapter');
    pBtn.disabled = !prev; nBtn.disabled = !next;
    pBtn.querySelector('b').textContent = prev ? prev.short : '';
    nBtn.querySelector('b').textContent = next ? next.short : '';
    const qh = $('#quizHereBtn');
    if (qh) qh.querySelector('span').textContent = `做本章题 · ${QUESTIONS.filter(q => q.chapters.includes(ch.id)).length}`;
  }

  function renderHubTabs(ch) {
    const holder = $('#hubTabs');
    holder.innerHTML = '';
    holder.append(el('span', 'hub-tab-label', '本章节点'));
    ch.hubs.forEach((hub, hi) => {
      const b = el('button', 'hub-chip'); b.type = 'button'; b.dataset.hub = `hub:${hi}`;
      b.append(el('span', 'hub-chip-idx', pad2(hi + 1)), el('span', 'hub-chip-name', hub.name), el('span', 'hub-chip-count', `${hub.quotes.length}条`));
      b.addEventListener('click', () => selectNode(`hub:${hi}`));
      holder.appendChild(b);
    });
  }

  function nodeButton(cls, key) {
    const b = el('button', `ph-node ${cls}`); b.type = 'button'; b.dataset.nodeKey = key; b.dataset.node = key;
    return b;
  }

  function flaggedQuotesForChapter(ch) {
    return ALL_QUOTES.filter(q => q.chapterId === ch.id && q.examFlags.length);
  }

  function renderChapterExamStrip(ch) {
    const strip = $('#chapterExamStrip'), chips = $('#chapterExamChips'), summary = $('#chapterExamSummary');
    const flagged = flaggedQuotesForChapter(ch);
    chips.innerHTML = '';
    if (!flagged.length) { strip.hidden = true; return; }
    strip.hidden = false;
    const keys = EXAM_KEYS.filter(k => flagged.some(q => q.examFlags.includes(k)));
    summary.textContent = `本章 ${ch.quoteCount} 条原文中，${flagged.length} 条含命题眼提示词 · 点击跳到对应原文`;
    for (const key of keys) {
      const count = flagged.filter(q => q.examFlags.includes(key)).length;
      const b = el('button', 'exam-chip'); b.type = 'button'; b.dataset.examKey = key;
      b.append(el('span', '', key), el('b', '', String(count)));
      b.title = `点击循环定位含“${key}”的原文`;
      b.addEventListener('click', () => cycleExamQuote(key));
      chips.appendChild(b);
    }
    const all = el('button', 'exam-chip exam-chip-all', '全部命题眼 →'); all.type = 'button';
    all.addEventListener('click', () => go('exam'));
    chips.appendChild(all);
  }

  function cycleExamQuote(key) {
    const ch = state.currentChapter; if (!ch) return;
    const list = flaggedQuotesForChapter(ch).filter(q => q.examFlags.includes(key));
    if (!list.length) return;
    let next = 0;
    if (state.selected && state.selected.startsWith('leaf:')) {
      const cur = state.selected.slice(5);
      const at = list.findIndex(q => q.id === cur);
      if (at >= 0) next = (at + 1) % list.length;
    }
    const target = list[next];
    selectNode(`leaf:${target.id}`);
    const info = state.nodeMap.get(`leaf:${target.id}`);
    if (info && info.el) info.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderGraph() {
    const ch = chapterById.get(state.chapterId);
    state.currentChapter = ch;
    state.nodeMap = new Map();
    state.edgeList = [];
    updateChapterHead(ch);
    renderHubTabs(ch);
    renderChapterExamStrip(ch);
    const nodesLayer = $('#nodesLayer'), edgesLayer = $('#edgesLayer'), world = $('#graphWorld'), mob = $('#mobileMap');
    nodesLayer.innerHTML = ''; edgesLayer.innerHTML = ''; mob.innerHTML = '';
    world.style.transform = 'none';
    world.style.height = '0px';
    $('#graphWorldWrap').style.height = '0px';
    world.className = 'graph-world' + (state.cloze ? ' is-cloze' : '');
    mob.className = 'mobile-map' + (state.cloze ? ' is-cloze' : '');

    const center = nodeButton('ph-center', 'center');
    center.append(el('span', 'center-kicker', '本章'), el('span', 'center-title', ch.short));
    nodesLayer.appendChild(center);
    state.nodeMap.set('center', { type: 'center', el: center });

    ch.hubs.forEach((hub, hi) => {
      const hkey = `hub:${hi}`;
      const hubTone = toneOf(hub.quotes[0] ? hub.quotes[0].tag : '');
      const hubEl = nodeButton(`ph-hub tone-${hubTone}`, hkey);
      hubEl.append(el('span', 'hub-idx', pad2(hi + 1)), el('span', 'hub-name', hub.name));
      nodesLayer.appendChild(hubEl);
      state.nodeMap.set(hkey, { type: 'hub', hi, el: hubEl });
      hub.quotes.forEach(q => {
        const qmeta = quoteById.get(q.id);
        const tone = qmeta ? qmeta.tone : toneOf(q.tag);
        const key = `leaf:${q.id}`;
        const leaf = nodeButton(`ph-leaf tone-${tone}`, key);
        leaf.dataset.leafId = q.id; leaf.dataset.hubKey = hkey;
        leaf.title = q.text;
        if (qmeta && qmeta.examFlags.length) leaf.classList.add('has-exam');
        const head = el('span', 'leaf-head');
        if (q.tag) head.append(el('span', 'leaf-tag', q.tag));
        if (qmeta && qmeta.examFlags.length) {
          const fl = el('span', 'leaf-flags');
          qmeta.examFlags.forEach(flag => fl.append(el('span', 'leaf-flag', flag)));
          head.append(fl);
        }
        if (head.childNodes.length) leaf.append(head);
        const tx = el('span', 'leaf-text'); appendExamMarked(tx, q.text); leaf.append(tx);
        nodesLayer.appendChild(leaf);
        state.nodeMap.set(key, { type: 'leaf', qid: q.id, key, tone, el: leaf, hubKey: hkey });
      });
    });
    $('#graphFootnote').textContent = `本章 ${ch.quoteCount} 条原文全部呈现在图中，每条的教材书页均可回看；高亮词为原文中的命题眼。`;

    // mobile map (the same original excerpts rendered as a vertical network)
    ch.hubs.forEach((hub, hi) => {
      const art = el('article', 'm-hub');
      const hd = el('header', 'm-hub-head');
      hd.append(el('span', 'm-hub-idx', pad2(hi + 1)), el('h3', '', hub.name), el('span', 'm-hub-count', `${hub.quotes.length} 条原文`));
      const list = el('div', 'm-quotes');
      hub.quotes.forEach(q => {
        const meta = quoteById.get(q.id);
        const tone = meta ? meta.tone : toneOf(q.tag);
        const b = el('button', `m-quote tone-${tone}`); b.type = 'button'; b.dataset.leafId = q.id; b.dataset.hubKey = `hub:${hi}`;
        const mh = el('span', 'm-quote-meta');
        if (q.tag) mh.append(el('span', 'm-quote-tag', q.tag));
        if (meta && meta.examFlags.length) {
          meta.examFlags.forEach(flag => mh.append(el('span', 'm-quote-flag', flag)));
        }
        mh.append(el('span', 'm-quote-page', `p.${q.book_page}`));
        const mtext = el('span', 'm-quote-text'); appendExamMarked(mtext, q.text);
        b.append(mh, mtext);
        b.addEventListener('click', () => selectNode(`leaf:${q.id}`));
        list.appendChild(b);
      });
      art.append(hd, list); mob.appendChild(art);
    });

    // first restore any pending selection after the DOM exists
    state.graphLaidOut = false;
    layoutGraph();
    updateClozeUI();

    if (state.pendingSelect) {
      const wanted = state.pendingSelect;
      state.pendingSelect = null;
      selectNode(wanted, true);
    } else {
      clearSelection(true);
    }
  }

  function curvePath(x1, y1, x2, y2, vertical) {
    if (vertical) {
      const my = y1 + (y2 - y1) * 0.52;
      return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${my.toFixed(1)}, ${x2.toFixed(1)} ${my.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    }
    const mx = x1 + (x2 - x1) * 0.48;
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${mx.toFixed(1)} ${y1.toFixed(1)}, ${mx.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  }

  function addEdge(from, to, tone, vertical, hubKey) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const p = document.createElementNS(svgNS, 'path');
    p.setAttribute('class', 'ph-edge');
    p.setAttribute('data-from', from); p.setAttribute('data-to', to);
    if (hubKey) p.setAttribute('data-hub', hubKey);
    const colors = { effect: '#b47a1b', use: '#3f6ea4', caution: '#bb5845', process: '#2b817b', neutral: '#819086' };
    p.setAttribute('stroke', colors[tone] || colors.neutral);
    p.setAttribute('stroke-opacity', tone === 'hub' ? '.36' : '.48');
    p.setAttribute('stroke-width', '1.55');
    state.edgeList.push({ el: p, from, to, hubKey });
    return p;
  }

  function positionNode(key, x, y) {
    const info = state.nodeMap.get(key); if (!info) return null;
    const node = info.el;
    node.style.left = `${Math.round(x)}px`; node.style.top = `${Math.round(y)}px`;
    return { x: x + node.offsetWidth / 2, y: y + node.offsetHeight / 2, w: node.offsetWidth, h: node.offsetHeight, left: x, top: y, right: x + node.offsetWidth, bottom: y + node.offsetHeight };
  }

  function layoutGraph() {
    const ch = state.currentChapter; if (!ch) return;
    const wrap = $('#graphWorldWrap'), world = $('#graphWorld'), edges = $('#edgesLayer');
    if (!wrap || getComputedStyle(wrap).display === 'none') { state.graphLaidOut = false; return; }
    const nodesLayer = $('#nodesLayer');
    const centerInfo = state.nodeMap.get('center');
    if (!centerInfo) return;
    const W = 1200;
    const gapY = 8;
    const centerW = 228, centerH = centerInfo.el.offsetHeight;
    const hubInfo = ch.hubs.map((hub, hi) => {
      const key = `hub:${hi}`;
      const elHub = state.nodeMap.get(key).el;
      const leaves = hub.quotes.map(q => {
        const lk = `leaf:${q.id}`, info = state.nodeMap.get(lk);
        if (!info || !info.el) return null;
        return { key: lk, q, el: info.el, h: info.el.offsetHeight, hubKey: key };
      }).filter(Boolean);
      return { hi, key, hub, el: elHub, hubH: elHub.offsetHeight, leaves, leavesH: leaves.reduce((s, x) => s + x.h, 0) + gapY * Math.max(0, leaves.length - 1) };
    });

    edges.innerHTML = '';
    edges.setAttribute('viewBox', `0 0 ${W} 800`); // height reset below
    state.edgeList = [];
    const paths = [];
    let H = 800;

    if (hubInfo.length === 1) {
      // One-node chapters: a calm vertical spine.
      const single = hubInfo[0];
      const cX = W / 2, cY = 26;
      const centerPos = positionNode('center', cX - centerW / 2, cY);
      const hubY = cY + centerH + 48;
      const hubX = cX - 83;
      const hubPos = positionNode(single.key, hubX, hubY);
      const rowGap = 10, colGap = 28;
      const colW = 260, cols = single.leaves.length > 1 ? 2 : 1;
      const gridW = cols * colW + (cols - 1) * colGap;
      const startX = cX - gridW / 2;
      const rows = [];
      single.leaves.forEach((leaf, i) => {
        const r = Math.floor(i / cols), c = i % cols;
        if (!rows[r]) rows[r] = { left: startX + c * (colW + colGap), top: 0, h: 0 };
        rows[r].h = Math.max(rows[r].h, leaf.h);
      });
      let rowTop = hubY + single.hubH + 38;
      for (const r of rows) { r.top = rowTop; rowTop += r.h + rowGap; }
      single.leaves.forEach((leaf, i) => {
        const r = Math.floor(i / cols), c = i % cols;
        const lx = startX + c * (colW + colGap);
        const ly = rows[r].top + (rows[r].h - leaf.h) / 2;
        const lp = positionNode(leaf.key, lx, ly);
        paths.push({ el: addEdge(single.key, leaf.key, toneOf(leaf.q.tag), true, single.key), d: curvePath(hubPos.x, hubPos.bottom, lp.x, lp.top, true) });
      });
      paths.unshift({ el: addEdge('center', single.key, 'hub', true, single.key), d: curvePath(centerPos.x, centerPos.bottom, hubPos.x, hubPos.top, true) });
      H = Math.ceil(rowTop + 26);
      nodesLayer.style.height = `${H}px`;
    } else {
      // Multi-node chapters: two balanced wings around the chapter.
      const branchGap = 28;
      // With every excerpt shown, choose the most even two-wing partition
      // (at most 7 hubs per chapter, so an exact 2^n search is tiny).
      const n = hubInfo.length;
      const sideH0 = arr => arr.reduce((s, m) => s + Math.max(m.hubH, m.leavesH), 0) + branchGap * Math.max(0, arr.length - 1);
      let best = null;
      for (let mask = 1; mask < (1 << n) - 1; mask++) {
        const L = [], R = [];
        for (let i = 0; i < n; i++) ((mask & (1 << i)) ? L : R).push(hubInfo[i]);
        const lh = sideH0(L), rh = sideH0(R), mx = Math.max(lh, rh);
        const score = mx * 10000 + Math.abs(lh - rh);
        if (!best || score < best.score) best = { score, L, R };
      }
      const left = best.L, right = best.R;
      left.sort((a, b) => a.hi - b.hi); right.sort((a, b) => a.hi - b.hi);
      const sideH = sideH0;
      const maxSide = Math.max(sideH(left), sideH(right));
      H = Math.max(720, Math.ceil(maxSide + 86));
      const centerY = H / 2;
      const cX = W / 2;
      const centerPos = positionNode('center', cX - centerW / 2, centerY - centerH / 2);
      const leafXLeft = 10, hubXLeft = 288;
      const hubXRight = 746, leafXRight = 930;
      function placeSide(arr, side) {
        const total = sideH(arr);
        let y = (H - total) / 2;
        for (const m of arr) {
          const blockH = Math.max(m.hubH, m.leavesH);
          const hubX = side === 'left' ? hubXLeft : hubXRight;
          const leafX = side === 'left' ? leafXLeft : leafXRight;
          const hubY = y + (blockH - m.hubH) / 2;
          const hp = positionNode(m.key, hubX, hubY);
          let ly = y + (blockH - m.leavesH) / 2;
          for (const leaf of m.leaves) {
            const lp = positionNode(leaf.key, leafX, ly);
            const tone = toneOf(leaf.q.tag);
            const c1 = side === 'left' ? hp.left : hp.right;
            const c2 = side === 'left' ? lp.right : lp.left;
            const d = side === 'left' ? curvePath(c1, hp.y, c2, lp.y, false) : curvePath(c1, hp.y, c2, lp.y, false);
            paths.push({ el: addEdge(m.key, leaf.key, tone, false, m.key), d });
            ly += leaf.h + gapY;
          }
          const cd = side === 'left' ? curvePath(centerPos.x, centerPos.y, hp.right, hp.y, false) : curvePath(centerPos.x, centerPos.y, hp.left, hp.y, false);
          paths.unshift({ el: addEdge('center', m.key, 'hub', false, m.key), d: cd });
          y += blockH + branchGap;
        }
      }
      placeSide(left, 'left'); placeSide(right, 'right');
    }
    edges.setAttribute('viewBox', `0 0 ${W} ${H}`);
    for (const p of paths) { p.el.setAttribute('d', p.d); edges.appendChild(p.el); }
    world.style.height = `${H}px`;
    const wrapW = wrap.clientWidth;
    const scale = Math.min(1.04, wrapW / W);
    world.style.transform = `scale(${scale})`;
    wrap.style.height = `${Math.ceil(H * scale)}px`;
    state.graphLaidOut = true;
    applySelectionClasses();
  }

  function clearSelection(skipLayout) {
    state.selected = null; state.revealed.clear();
    if (!skipLayout) applySelectionClasses();
    else applySelectionClasses();
    updateClozeUI();
    showExcerptEmpty();
    $$('.hub-chip.is-active').forEach(n => n.classList.remove('is-active'));
  }

  function applySelectionClasses() {
    const world = $('#graphWorld');
    const nodes = state.nodeMap;
    $$('.ph-node', world).forEach(n => n.classList.remove('is-active', 'is-path', 'is-selected'));
    for (const p of state.edgeList) p.el.classList.remove('is-active');
    const tabs = $$('#hubTabs .hub-chip'); tabs.forEach(t => t.classList.remove('is-active'));
    $$('#chapterExamChips .exam-chip').forEach(t => t.classList.remove('is-active'));
    $$('.m-quote').forEach(n => n.classList.remove('is-selected'));
    world.classList.remove('ph-world-has-focus');
    const key = state.selected;
    if (!key || !nodes.has(key) || nodes.get(key).type === 'center') {
      // still sync revealed classes / cloze state
      for (const [k, info] of nodes) {
        if (info.type === 'leaf' && info.el) info.el.classList.toggle('is-revealed', state.cloze && state.revealed.has(info.qid));
      }
      $$('.m-quote').forEach(n => n.classList.toggle('is-revealed', state.cloze && state.revealed.has(n.dataset.leafId)));
      return;
    }
    const info = nodes.get(key);
    const active = new Set(['center', key]);
    let hubKey;
    if (info.type === 'leaf') { hubKey = info.hubKey; active.add(hubKey); state.revealed.add(info.qid); }
    else if (info.type === 'hub') { hubKey = key; const ch = state.currentChapter; ch.hubs[info.hi].quotes.forEach(q => active.add(`leaf:${q.id}`)); }
    for (const k of active) { const i = nodes.get(k); if (i && i.el) i.el.classList.add('is-active'); }
    world.classList.add('ph-world-has-focus');
    for (const p of state.edgeList) {
      const both = active.has(p.from) && active.has(p.to);
      if (!both) continue;
      let on = false;
      if (info.type === 'hub') on = p.from === 'center' || p.to === 'center' || p.hubKey === hubKey;
      else if (info.type === 'leaf') on = p.from === 'center' || p.to === 'center' || p.from === key || p.to === key;
      if (on) p.el.classList.add('is-active');
    }
    const hiMatch = hubKey && hubKey.match(/^hub:(\d+)$/);
    if (hiMatch) { const t = tabs[Number(hiMatch[1])]; if (t) t.classList.add('is-active'); }
    if (info.type === 'leaf') {
      const qm = quoteById.get(info.qid);
      if (qm) qm.examFlags.forEach(flag => { const t = $(`#chapterExamChips .exam-chip[data-exam-key="${flag}"]`); if (t) t.classList.add('is-active'); });
    }
    for (const [k, i] of nodes) {
      if (i.type === 'leaf' && i.el) i.el.classList.toggle('is-selected', k === key);
    }
    if (info.type === 'leaf') {
      $$('.m-quote').forEach(n => n.classList.toggle('is-selected', n.dataset.leafId === info.qid));
    } else {
      $$('.m-quote').forEach(n => n.classList.remove('is-selected'));
    }
    // reveal state for cloze
    for (const [k, i] of nodes) {
      if (i.type === 'leaf' && i.el) i.el.classList.toggle('is-revealed', state.cloze && state.revealed.has(i.qid));
    }
    $$('.m-quote').forEach(n => n.classList.toggle('is-revealed', state.cloze && state.revealed.has(n.dataset.leafId)));
  }

  function cssEscape(s) { return String(s).replace(/["\\]/g, '\\$&'); }

  function selectNode(key, fromRender) {
    if (!state.nodeMap.has(key)) return;
    const info = state.nodeMap.get(key);
    if (info.type === 'center') { clearSelection(); return; }
    state.selected = key;
    if (info.type === 'leaf') state.revealed.add(info.qid);
    applySelectionClasses();
    updateClozeUI();
    showExcerpt(key);
  }

  function updateClozeUI() {
    const on = state.cloze;
    const btn = $('#clozeToggle');
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.querySelector('use').setAttribute('href', on ? '#i-eye' : '#i-eye-off');
    btn.querySelector('span').textContent = on ? '恢复显示' : '遮住原文';
    const world = $('#graphWorld'), mob = $('#mobileMap');
    if (world) world.classList.toggle('is-cloze', on);
    if (mob) mob.classList.toggle('is-cloze', on);
    const total = state.currentChapter ? state.currentChapter.quoteCount : 0;
    $('#clozeStat').textContent = on ? `已揭示 ${Math.min(state.revealed.size, total)} / ${total}` : '';
    // when switching off, hide all blurs/revealed states visually
    if (!on) {
      $$('.ph-leaf.is-revealed,.m-quote.is-revealed').forEach(n => n.classList.remove('is-revealed'));
    } else if (state.selected) {
      for (const n of $$('.ph-leaf,.m-quote').values()) {
        const id = n.dataset.leafId; if (id && state.revealed.has(id)) n.classList.add('is-revealed');
      }
      const info = state.nodeMap.get(state.selected);
      if (info && info.type === 'leaf' && info.el) info.el.classList.add('is-revealed');
    }
  }

  function showExcerptEmpty() {
    $('#excerptEmpty').hidden = false;
    $('#excerptDetail').hidden = true;
    $('#excerptDetail').innerHTML = '';
  }

  function showExcerpt(key) {
    const info = state.nodeMap.get(key); if (!info) { showExcerptEmpty(); return; }
    const ch = state.currentChapter;
    $('#excerptEmpty').hidden = true;
    const box = $('#excerptDetail'); box.hidden = false; box.innerHTML = '';
    if (info.type === 'leaf') {
      const q = quoteById.get(info.qid);
      const meta = el('div', 'excerpt-meta');
      if (q.tag) meta.append(el('span', `tone-chip tone-${q.tone}`, q.tag));
      meta.append(el('span', 'excerpt-path', `${ch.title} · ${q.hubName}`));
      const quote = el('blockquote', 'excerpt-quote'); appendExamMarked(quote, q.text);
      const source = el('div', 'excerpt-source');
      const from = el('span', 'from'); from.append(icon('book'), document.createTextNode('教材原文 · 书页 '), el('b', '', `p.${q.book_page}`));
      const pageBtn = el('button', 'page-link'); pageBtn.type = 'button'; pageBtn.dataset.page = q.pdf_page; pageBtn.dataset.quote = q.id; pageBtn.append(icon('page'), document.createTextNode('查看原书页'));
      source.append(from, pageBtn);
      box.append(meta, quote, source);
    } else {
      const hub = ch.hubs[info.hi];
      const head = el('div', 'excerpt-hub-head');
      head.append(el('h3', '', hub.name), el('span', '', `本章节点的 ${hub.quotes.length} 条教材原文 · 点选可单条放大`));
      const list = el('div', 'excerpt-list');
      hub.quotes.forEach(q => {
        const meta = quoteById.get(q.id); const tone = meta ? meta.tone : toneOf(q.tag);
        const item = el('button', `excerpt-item tone-${tone}`); item.type = 'button'; item.dataset.leafId = q.id;
        const mh = el('span', 'ei-meta'); if (q.tag) mh.append(el('span', 'ei-tag', q.tag)); mh.append(el('span', '', `p.${q.book_page}`));
        const eiText = el('span', 'ei-text'); appendExamMarked(eiText, q.text);
        item.append(mh, eiText);
        item.addEventListener('click', () => selectNode(`leaf:${q.id}`));
        list.appendChild(item);
      });
      box.append(head, list);
    }
  }

  // ---------- Practice ----------
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function rebuildDeck() {
    const pool = state.practiceScope === 'all' ? ALL_QUOTES : ALL_QUOTES.filter(q => q.chapterId === state.practiceScope);
    state.practiceDeck = shuffle(pool.map(q => q.id));
    state.practicePos = 0; state.practiceFlipped = false;
  }
  function renderPracticeScope() {
    const box = $('#practiceScope'); box.innerHTML = '';
    box.append(el('span', 'scope-label', '抽背范围'));
    const all = el('button', 'scope-btn' + (state.practiceScope === 'all' ? ' is-active' : ''), `全部章节 · ${TOTAL_QUOTES}条`); all.type = 'button'; all.dataset.scope = 'all';
    box.append(all);
    const ch = chapterById.get(state.chapterId);
    const cur = el('button', 'scope-btn' + (state.practiceScope === ch.id ? ' is-active' : ''), `当前章 · ${ch.short} · ${ch.quoteCount}条`); cur.type = 'button'; cur.dataset.scope = ch.id;
    box.append(cur);
    box.querySelectorAll('.scope-btn').forEach(b => b.addEventListener('click', () => {
      state.practiceScope = b.dataset.scope; state.practiceDeck = []; rebuildDeck(); saveStored(); renderPractice();
    }));
  }
  function renderPractice() {
    const chForScope = chapterById.get(state.chapterId);
    if (state.practiceScope !== 'all' && !chapterById.has(state.practiceScope)) state.practiceScope = 'all';
    const expectedScope = state.practiceScope;
    if (!state.practiceDeck || !state.practiceDeck.length || state.practiceDeck.some(id => { const q = quoteById.get(id); return !q || (expectedScope !== 'all' && q.chapterId !== expectedScope); }) || state.practiceDeckScope !== expectedScope) {
      state.practiceDeckScope = expectedScope; rebuildDeck();
    }
    renderPracticeScope();
    renderPracticeCard();
  }
  function renderPracticeCard() {
    const deck = state.practiceDeck; if (!deck.length) return;
    state.practicePos = Math.max(0, Math.min(state.practicePos, deck.length - 1));
    const q = quoteById.get(deck[state.practicePos]);
    const front = $('#flashFront'), back = $('#flashBack');
    front.hidden = state.practiceFlipped; back.hidden = !state.practiceFlipped;
    $('#practiceCounter').textContent = `${pad2(state.practicePos + 1)} / ${deck.length}`;
    $('#practiceKnownText').textContent = `已记住 ${state.known.size} 条`;
    $('#flipCardBtn').querySelector('span').textContent = state.practiceFlipped ? '翻回线索' : '显示原文';
    $('#knownCardBtn').disabled = !state.practiceFlipped;
    // front
    front.innerHTML = '';
    const ftop = el('div', 'flash-top');
    ftop.append(el('span', 'flash-chapter', `第${pad2(q.chapterNum || chapterById.get(q.chapterId).num)}章 ${q.chapterShort}`), starsEl(chapterById.get(q.chapterId)));
    const fc = el('div', 'flash-center');
    fc.append(el('p', 'flash-label', '请回忆教材原文'), el('h2', 'flash-hub', q.hubName), el('span', 'flash-tagline', q.tag || '原文摘录'));
    const fb = el('div', 'flash-bottom'); fb.append(icon('flip'), document.createTextNode('点击卡片，或按空格翻转'));
    front.append(ftop, fc, fb);
    // back
    back.className = `flash-face flash-back tone-${q.tone}`;
    back.innerHTML = '';
    const btop = el('div', 'flash-top');
    btop.append(el('span', 'flash-chapter', `第${pad2(chapterById.get(q.chapterId).num)}章 ${q.chapterShort} · ${q.hubName}`));
    if (q.tag) btop.append(el('span', 'flash-tag tone-' + q.tone, q.tag));
    const ans = el('div', 'flash-answer');
    const flashQuote = el('blockquote'); appendExamMarked(flashQuote, q.text);
    ans.append(el('span', 'flash-hub-small', '教材原文'), flashQuote);
    const bfoot = el('div', 'flash-back-foot');
    const from = el('span', '', `《药理学》第5版 · 教材 p.${q.book_page}`);
    const pb = el('button', 'page-link'); pb.type = 'button'; pb.dataset.page = q.pdf_page; pb.dataset.quote = q.id; pb.append(icon('page'), document.createTextNode('查看原书页'));
    pb.addEventListener('click', ev => { ev.stopPropagation(); openPageModal(Number(pb.dataset.page), pb.dataset.quote || ''); });
    bfoot.append(from, pb);
    back.append(btop, ans, bfoot);
  }
  function togglePracticeFlip() {
    if (anyModalOpen()) return;
    state.practiceFlipped = !state.practiceFlipped;
    renderPracticeCard();
  }
  function movePractice(delta) {
    if (anyModalOpen() || !state.practiceDeck.length) return;
    state.practicePos = (state.practicePos + delta + state.practiceDeck.length) % state.practiceDeck.length;
    state.practiceFlipped = false;
    renderPracticeCard();
  }
  function markPracticeKnown() {
    if (anyModalOpen() || !state.practiceFlipped) return;
    const id = state.practiceDeck[state.practicePos];
    state.known.add(id); saveStored();
    showToast('已记住这一条原文');
    movePractice(1);
  }
  function startPractice(scope) {
    if (scope) state.practiceScope = scope;
    if (state.practiceScope !== 'all' && !chapterById.has(state.practiceScope)) state.practiceScope = 'all';
    state.practiceDeck = []; state.practiceDeckScope = null; state.practicePos = 0; state.practiceFlipped = false;
    saveStored();
    go('practice');
  }

  // ---------- Search ----------
  function normalizeForSearch(s) { return (s || '').toLowerCase().replace(/\s+/g, ''); }
  function buildSearchIndex() {
    // cheap scoring over 49 chapters, 155 hubs and 426 quotes
  }
  function searchAll(raw) {
    const phrase = normalizeForSearch(raw);
    const terms = raw.toLowerCase().trim().split(/\s+/).filter(Boolean);
    if (!phrase) return [];
    const out = [];
    for (const ch of chapters) {
      const cn = normalizeForSearch(ch.title + ' ' + ch.short + ' ' + ch.part);
      if (cn.includes(phrase)) out.push({ kind: 'chapter', score: 100, ch });
    }
    for (const ch of chapters) {
      ch.hubs.forEach((hub, hi) => {
        const hn = normalizeForSearch(hub.name);
        const hay = normalizeForSearch(ch.title + ' ' + hub.name);
        let score = 0;
        if (hn === phrase) score = 150; else if (hn.includes(phrase)) score = 125;
        else if (terms.every(t => hay.includes(normalizeForSearch(t)))) score = 70;
        if (score) out.push({ kind: 'hub', score, ch, hub, hi });
      });
    }
    for (const q of ALL_QUOTES) {
      const textN = normalizeForSearch(q.text), tagN = normalizeForSearch(q.tag), hubN = normalizeForSearch(q.hubName);
      const chN = normalizeForSearch(q.chapterTitle + ' ' + q.chapterShort);
      const all = `${hubN}${tagN}${textN}${chN}`;
      let score = 0;
      if (textN.includes(phrase)) score = 95;
      else if (hubN.includes(phrase) && tagN.includes(phrase)) score = 92;
      else if (tagN.includes(phrase)) score = 55;
      else if (terms.length > 1 && terms.every(t => all.includes(normalizeForSearch(t)))) score = 65;
      if (terms.length > 1) {
        const per = terms.map(t => normalizeForSearch(t));
        if (per.every(t => textN.includes(t))) score = Math.max(score, 90);
        if (per.every(t => (hubN + tagN + textN).includes(t)) && per.some(t => hubN.includes(t))) score = Math.max(score, 88);
      }
      if (score) out.push({ kind: 'quote', score, ch: chapterById.get(q.chapterId), q });
    }
    for (const t of TERMS) {
      const termN = normalizeForSearch(t.term);
      const hay = normalizeForSearch(`${t.term} ${t.category} ${t.chapterTitle} ${t.chapterShort} ${t.text}`);
      const textN = normalizeForSearch(t.text);
      let score = 0;
      if (termN === phrase) score = 155;
      else if (termN.includes(phrase)) score = 132;
      else if (textN.includes(phrase)) score = 98;
      else if (terms.length > 1 && terms.every(x => hay.includes(normalizeForSearch(x)))) score = 70;
      if (score) out.push({ kind: 'term', score, term: t });
    }
    for (const lc of LECTURE.chapters) {
      for (const b of lc.blocks) {
        if (b.kind !== 'p') continue;
        const textN = normalizeForSearch(b.text);
        const hay = normalizeForSearch(`${lc.chapterLabel} ${lc.title} ${b.text}`);
        let score = 0;
        if (textN.includes(phrase)) score = 92;
        else if (terms.length > 1 && terms.every(t => hay.includes(normalizeForSearch(t)))) score = 58;
        const topicN = normalizeForSearch(b.topic || '');
        if (topicN && topicN.includes(phrase)) score = Math.max(score, textN.includes(phrase) ? 128 : 118);
        if (score) out.push({ kind: 'lecture', score, ch: lc, block: b });
      }
    }
    for (const np of NOTES.pages) {
      const textN = normalizeForSearch(np.text);
      if (textN.includes(phrase)) out.push({ kind: 'notes', score: 86, page: np });
      else if (terms.length > 1 && terms.every(t => textN.includes(normalizeForSearch(t)))) out.push({ kind: 'notes', score: 54, page: np });
    }
    const pageKey = o => o.q ? o.q.book_page : o.term ? o.term.book_page : o.block ? (o.block.book_page || 999) : o.page ? o.page.page : o.ch.num;
    out.sort((a, b) => b.score - a.score || pageKey(a) - pageKey(b));
    return out.slice(0, 36);
  }
  function safeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function appendHighlighted(target, text, rawTerms) {
    const terms = [...new Set(rawTerms.map(t => t.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
    if (!terms.length) { target.textContent = text; return; }
    const re = new RegExp(`(${terms.map(safeRegex).join('|')})`, 'gi');
    const pieces = text.split(re);
    for (const piece of pieces) {
      if (!piece) continue;
      if (terms.some(t => t.toLowerCase() === piece.toLowerCase()) || re.test(piece)) {
        const m = el('mark', '', piece); target.appendChild(m);
      } else target.appendChild(document.createTextNode(piece));
      re.lastIndex = 0;
    }
  }
  function searchContextSnippet(text, raw) {
    const q = raw.trim().toLowerCase();
    if (!q) return text.slice(0, 220);
    const lower = text.toLowerCase();
    let at = lower.indexOf(q);
    if (at < 0) for (const t of q.split(/\s+/)) { if (t) { at = lower.indexOf(t); if (at >= 0) break; } }
    if (at < 0) return text.slice(0, 220);
    const start = Math.max(0, at - 65), end = Math.min(text.length, at + q.length + 145);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  }
  function renderSearch(raw) {
    const holder = $('#searchResults'), hints = $('#searchHints');
    holder.innerHTML = '';
    const query = raw.trim();
    if (!query) { hints.hidden = false; return; }
    hints.hidden = true;
    const results = searchAll(query);
    if (!results.length) {
      const empty = el('div', 'search-empty', '没有找到对应原文。可换一个更短的关键词，如“阿托品”“首选”“肝毒性”。');
      holder.appendChild(empty); return;
    }
    holder.append(el('div', 'search-summary', `找到 ${results.length} 个相关位置${results.length === 36 ? '（仅显示前 36 个）' : ''}`));
    const terms = query.split(/\s+/).filter(Boolean);
    results.forEach((r, i) => {
      const b = el('button', 'search-result'); b.type = 'button'; b.dataset.result = String(i);
      if (r.kind === 'chapter') {
        b.append(el('span', 'sr-kind k-chapter', '章'), (() => { const x = el('span', 'sr-body'); const t = el('span', 'sr-title'); appendHighlighted(t, r.ch.title, terms); const s = el('span', 'sr-snippet', `${r.ch.hubs.length} 个节点 · ${r.ch.quoteCount} 条原文摘录`); x.append(t, s); return x; })(), el('span', 'sr-meta', `第${pad2(r.ch.num)}章`));
      } else if (r.kind === 'hub') {
        const x = el('span', 'sr-body'); const t = el('span', 'sr-title'); appendHighlighted(t, r.hub.name, terms);
        const s = el('span', 'sr-snippet', `${r.ch.title} · ${r.hub.quotes.length} 条原文`);
        x.append(t, s); b.append(el('span', 'sr-kind k-hub', '节点'), x, el('span', 'sr-meta', `p.${r.hub.quotes[0].book_page}`));
      } else if (r.kind === 'term') {
        const t = r.term; const x = el('span', 'sr-body');
        const tt = el('span', 'sr-title'); appendHighlighted(tt, t.term, terms);
        const s = el('span', 'sr-snippet'); appendHighlighted(s, t.text, terms);
        x.append(tt, s);
        b.append(el('span', 'sr-kind k-term', '名词'), x, el('span', 'sr-meta', t.bookPageLabel || `p.${t.book_page}`));
      } else if (r.kind === 'lecture') {
        const ch = r.ch, blk = r.block; const x = el('span', 'sr-body');
        const tt = el('span', 'sr-title'); appendHighlighted(tt, ch.title + (blk.topic ? ` · ${blk.topic}` : ''), terms);
        const s = el('span', 'sr-snippet'); appendHighlighted(s, blk.text, terms);
        x.append(tt, s);
        b.append(el('span', 'sr-kind k-lecture', '红字'), x, el('span', 'sr-meta', blk.pages.length ? `p.${blk.pages[0]}` : '课堂'));
      } else if (r.kind === 'notes') {
        const x = el('span', 'sr-body');
        const tt = el('span', 'sr-title', `笔记总结 · 第 ${r.page.page} 页`);
        const s = el('span', 'sr-snippet'); appendHighlighted(s, searchContextSnippet(r.page.text, query), terms);
        x.append(tt, s);
        b.append(el('span', 'sr-kind k-notes', '笔记'), x, el('span', 'sr-meta', `p.${r.page.page}`));
      } else {
        const q = r.q; const x = el('span', 'sr-body');
        const t = el('span', 'sr-title'); appendHighlighted(t, `${q.hubName}${q.tag ? ' · ' + q.tag : ''}`, terms);
        const s = el('span', 'sr-snippet'); appendHighlighted(s, q.text, terms);
        x.append(t, s); b.append(el('span', 'sr-kind k-quote', '原文'), x, el('span', 'sr-meta', `p.${q.book_page}`));
      }
      b.addEventListener('click', () => {
        closeModals();
        if (r.kind === 'chapter') go('graph', { chapterId: r.ch.id });
        else if (r.kind === 'hub') go('graph', { chapterId: r.ch.id, selection: `hub:${r.hi}` });
        else if (r.kind === 'term') { state.termFilter = 'all'; state.termFocus = r.term.id; go('terms'); }
        else if (r.kind === 'lecture') { state.lectureSource = 'red'; state.lectureFocus = r.block.id; go('lecture'); }
        else if (r.kind === 'notes') { state.lectureSource = 'notes'; state.notesFocus = r.page.page; go('lecture'); }
        else go('graph', { chapterId: r.ch.id, selection: `leaf:${r.q.id}` });
      });
      holder.appendChild(b);
    });
  }
  function openSearch() {
    openModal('searchModal');
    const input = $('#searchInput');
    input.value = ''; renderSearch('');
    setTimeout(() => input.focus(), 30);
  }

  // ---------- Evidence modal ----------
  function originLabel(pages) {
    const nums = [...new Set(pages.map(p => p - 21))].sort((a, b) => a - b);
    if (nums.length === 1) return `p.${nums[0]}`;
    if (nums.length === 2 && nums[1] === nums[0] + 1) return `p.${nums[0]}–${nums[1]}`;
    return nums.map(n => `p.${n}`).join('、');
  }

  function pageRectsFor(quoteId, page) {
    return ((DATA.highlights || {})[quoteId] || {})[String(page)] || [];
  }

  function renderPageHighlights(quoteId, page) {
    const holder = $('#pageHighlights'); holder.innerHTML = '';
    const rects = pageRectsFor(quoteId, page);
    holder.dataset.count = String(rects.length);
    for (const [x, y, w, h] of rects) {
      const mark = el('span', 'page-highlight');
      mark.style.left = `${x}%`; mark.style.top = `${y}%`;
      mark.style.width = `${w}%`; mark.style.height = `${h}%`;
      holder.appendChild(mark);
    }
  }

  function scrollToPageHighlight() {
    const sc = $('#pageScroll');
    const marks = $$('#pageHighlights .page-highlight');
    if (!marks.length) { sc.scrollTo({ top: 0, left: 0, behavior: 'instant' }); return; }
    const sr = sc.getBoundingClientRect();
    let top = Infinity, left = Infinity, right = -Infinity, bottom = -Infinity;
    for (const m of marks) {
      const r = m.getBoundingClientRect();
      top = Math.min(top, r.top); left = Math.min(left, r.left);
      right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom);
    }
    const targetTop = sc.scrollTop + (top - sr.top) - sc.clientHeight * 0.30;
    const targetLeft = sc.scrollLeft + (left - sr.left) - sc.clientWidth / 2 + (right - left) / 2;
    sc.scrollTo({ top: Math.max(0, targetTop), left: Math.max(0, targetLeft), behavior: 'smooth' });
  }

  function showPage(pdfPage) {
    const ctx = state.pageContext; if (!ctx) return;
    const page = Math.max(PDF_FIRST_PAGE, Math.min(PDF_LAST_PAGE, Number(pdfPage)));
    ctx.pdfPage = page;
    const q = ctx.quoteId ? (quoteById.get(ctx.quoteId) || TERM_BY_ID.get(ctx.quoteId) || LECTURE_BY_ID.get(ctx.quoteId) || null) : null;
    const onSource = !q || ctx.sourcePages.includes(page);
    const label = `p.${page - 21}`;
    const origin = originLabel(ctx.sourcePages);
    const rects = q ? pageRectsFor(ctx.quoteId, page) : [];
    $('#pageModalTitle').textContent = `《药理学》第5版 · 教材 ${label}`;
    $('#pageModalContext').textContent = q
      ? `原文出处：${origin} · ${onSource ? '当前页即出处页' : `正在翻阅相邻原页 ${label}`}${rects.length ? ' · 黄色高亮即所点原文' : ''}`
      : `教材原页 · 当前 ${label}`;
    $('#pageModalQuote').hidden = !(q && onSource);
    const img = $('#pageImage');
    img.src = `assets/pages/pdf-${page}.webp`;
    img.alt = `《药理学》第5版教材 ${label}，PDF 第${page}页`;
    img.onerror = () => { img.alt = '原页图像未载入，请查看随附校验报告。'; };
    img.onload = () => { requestAnimationFrame(() => requestAnimationFrame(scrollToPageHighlight)); };
    renderPageHighlights(q ? ctx.quoteId : null, page);
    $('#pageScroll').classList.remove('is-zoomed');
    $('#pageScroll').scrollTop = 0;
    $('#pageZoomBtn').setAttribute('aria-pressed', 'false');
    $('#pageZoomBtn').lastChild.textContent = '放大';
    $('#pageModalFoot').textContent = `教材 ${label} · 共 ${PDF_LAST_PAGE - 21} 个教材页 · PDF 第 ${page} / ${PDF_LAST_PAGE} 页 · 扫描原页含原书红笔标记`;
    $('#pagePrevBtn').disabled = page <= PDF_FIRST_PAGE;
    $('#pageNextBtn').disabled = page >= PDF_LAST_PAGE;
    $('#pageOriginBtn').disabled = !q || onSource;
    state.pageContext.quote = q;
    if (img.complete && img.naturalWidth) requestAnimationFrame(() => requestAnimationFrame(scrollToPageHighlight));
    for (const pg of [page - 1, page + 1]) {
      if (pg >= PDF_FIRST_PAGE && pg <= PDF_LAST_PAGE) { const im = new Image(); im.src = `assets/pages/pdf-${pg}.webp`; }
    }
  }

  function turnPage(delta) {
    if (!state.pageContext) return;
    const next = state.pageContext.pdfPage + delta;
    if (next < PDF_FIRST_PAGE || next > PDF_LAST_PAGE) return;
    showPage(next);
  }

  function openPageModal(pdfPage, quoteId) {
    const q = quoteId ? (quoteById.get(quoteId) || TERM_BY_ID.get(quoteId) || LECTURE_BY_ID.get(quoteId) || null) : null;
    const sourcePages = q ? [...new Set(q.pdf_pages || [q.pdf_page || Number(pdfPage)])] : [Number(pdfPage)];
    state.pageContext = { pdfPage: Number(pdfPage), sourcePdfPage: Number(pdfPage), quoteId, sourcePages };
    $('#pageModalKicker').textContent = '教材原页 · 可前后翻页';
    $('#pageModalQuote').innerHTML = '';
    if (q) appendExamMarked($('#pageModalQuote'), q.text);
    showPage(Number(pdfPage));
    openModal('pageModal');
  }

  // ---------- Question bank: question ↔ knowledge hub ↔ original book ----------
  const QUIZ_PAGE_SIZE = 1;
  const QUIZ_HUB_NAMES = [...new Set([
    ...chapters.flatMap(c => c.hubs.map(h => h.name)),
    ...TERMS.map(t => t.term || ''),
    ...LECTURE.chapters.flatMap(c => c.blocks.filter(b => b.kind === 'h').map(b => b.text.replace(/^[一二三四五六七八九十]+、/, ''))),
  ])].filter(s => s.length >= 2 && s.length <= 18 && s !== '药物').sort((a, b) => b.length - a.length);
  const QUIZ_NEG_RE = /不正确|错误|不属于|不包括|除外|无关|不能|不会|不是|没有|不用于|不引起|不具有|无效|禁忌证?|禁用|慎用|不宜/g;
  const QUIZ_KEY_RE = /首选|一线|主要|重要|关键|最(?:常见|严重|主要|有效|强|弱|敏感|适宜|重要|突出|明显|早|先|大|小|多|少|高|低|长|短|好)|特征性|典型|解救|抢救|拮抗|半衰期|作用机制|药理作用|临床应用|不良反应|适应证|禁忌证|正确|错误|口服|舌下|静脉|肌内|皮下|吸入|滴眼/g;
  const QUIZ_TOPIC_RE = /重症肌无力|帕金森病|阿尔茨海默病|精神分裂症|抑郁症|躁狂症|癫痫|惊厥|失眠|焦虑|心功能不全|心力衰竭|心衰|高血压|心绞痛|心肌梗死|心律失常|高脂血症|动脉粥样硬化|糖尿病|甲状腺功能亢进|甲状腺功能减退|甲亢|贫血|血栓|哮喘|慢性阻塞性肺疾病|消化性溃疡|胃溃疡|十二指肠溃疡|呕吐|腹泻|便秘|肝性脑病|青光眼|疼痛|发热|炎症|类风湿关节炎|痛风|感染|结核病|疟疾|阿米巴病|肿瘤|白血病|休克|中毒|有机磷酸酯类中毒|过敏反应|荨麻疹|晕动病|麻醉|手术后|抗病毒|抗真菌|寄生虫/g;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const qLetters = q => String(q.answer || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
  const qHubKey = (q, cid, hi) => (q.kps || []).some(k => k.chapterId === cid && k.hubIndex === hi);
  function quizStemHtml(q) {
    const text = q.stem || ''; const marks = [];
    const addMatches = (re, cls) => {
      re.lastIndex = 0; let m;
      while ((m = re.exec(text))) {
        const start = m.index, end = start + m[0].length;
        if (!m[0]) { re.lastIndex++; continue; }
        if (!marks.some(x => start < x.end && end > x.start)) marks.push({ start, end, cls });
      }
    };
    addMatches(QUIZ_NEG_RE, 'q-mark-neg'); addMatches(QUIZ_KEY_RE, 'q-mark-key'); addMatches(QUIZ_TOPIC_RE, 'q-mark-topic');
    for (const name of QUIZ_HUB_NAMES) {
      let at = text.indexOf(name);
      while (at >= 0) {
        const end = at + name.length;
        if (!marks.some(x => at < x.end && end > x.start)) marks.push({ start: at, end, cls: 'q-mark-kp' });
        at = text.indexOf(name, at + name.length);
      }
    }
    marks.sort((a, b) => a.start - b.start);
    let out = '', pos = 0;
    for (const m of marks) {
      if (m.start < pos) continue;
      out += esc(text.slice(pos, m.start)) + `<mark class="q-stem-mark ${m.cls}">${esc(text.slice(m.start, m.end))}</mark>`;
      pos = m.end;
    }
    return out + esc(text.slice(pos));
  }
  function questionChapter(q, cid) { return chapterById.get(cid); }
  function quizMatches(q) {
    if (state.quizType !== 'all' && q.type !== state.quizType) return false;
    if (state.quizChapter !== 'all' && !q.chapters.includes(state.quizChapter)) return false;
    if (state.quizHub !== 'all') {
      const [cid, hi] = state.quizHub.split(':');
      if (!qHubKey(q, cid, Number(hi))) return false;
    }
    const raw = state.quizQuery.trim().toLowerCase();
    if (raw) {
      const hay = [q.stem, ...(q.options || []).map(o => o.text), q.answer || '', q.analysis || '', q.reference || '',
        ...(q.kps || []).map(k => k.name), ...q.chapters.map(cid => (chapterById.get(cid) || {}).short || '')].join(' ').toLowerCase();
      if (!raw.split(/\s+/).every(t => hay.includes(t))) return false;
    }
    return true;
  }
  function quizChapterOptions() {
    const qc = {}; QUESTIONS.forEach(q => q.chapters.forEach(cid => { qc[cid] = (qc[cid] || 0) + 1; }));
    const sel = $('#quizChapter'); if (!sel) return;
    sel.innerHTML = '<option value="all">全部章节</option>';
    for (const ch of chapters) {
      const o = document.createElement('option'); o.value = ch.id; o.textContent = `第${pad2(ch.num)}章 ${ch.short}（${qc[ch.id] || 0}题）`; sel.appendChild(o);
    }
    sel.value = state.quizChapter;
  }
  function quizHubOptions() {
    const sel = $('#quizHub'); if (!sel) return;
    const counts = {}; QUESTIONS.forEach(q => (q.kps || []).forEach(k => { const key = `${k.chapterId}:${k.hubIndex}`; counts[key] = (counts[key] || 0) + 1; }));
    const prev = state.quizHub;
    sel.innerHTML = '<option value="all">全部知识点</option>';
    for (const ch of chapters) {
      if (state.quizChapter !== 'all' && state.quizChapter !== ch.id) continue;
      ch.hubs.forEach((h, hi) => {
        const key = `${ch.id}:${hi}`; const o = document.createElement('option'); o.value = key;
        o.textContent = `第${pad2(ch.num)}章 ${ch.short} · ${h.name}（${counts[key] || 0}题）`;
        sel.appendChild(o);
      });
    }
    if (!sel.querySelector(`option[value="${prev}"]`)) state.quizHub = 'all';
    sel.value = state.quizHub;
  }
  function quizOptionClass(q, key) {
    const answer = qLetters(q); const picked = state.quizPicked.get(q.id) || []; const revealed = state.quizRevealed.has(q.id);
    const draft = state.quizDraft.get(q.id) || [];
    const cls = ['q-option'];
    if (revealed) {
      if (answer.includes(key)) cls.push('is-correct');
      if (picked.includes(key) && !answer.includes(key)) cls.push('is-wrong');
      if (picked.includes(key)) cls.push('is-picked');
    } else if (draft.includes(key)) cls.push('is-picked');
    return cls.join(' ');
  }
  function quizCard(q) {
    const revealed = state.quizRevealed.has(q.id);
    const picked = state.quizPicked.get(q.id) || [];
    const ans = qLetters(q);
    const chaptersHtml = q.chapters.map(cid => { const c = chapterById.get(cid); return c ? `<button class="q-chip q-chapter" type="button" data-qchapter="${cid}" title="去本章图谱">第${pad2(c.num)}章 ${esc(c.short)}</button>` : ''; }).join('');
    const opts = q.type === 'choice' ? `<div class="q-options">${(q.options || []).map(o => `<button class="${quizOptionClass(q, o.key)}" type="button" data-qoption="${esc(o.key)}" data-qid="${q.id}" ${revealed ? 'disabled' : ''}><b>${esc(o.key)}</b><span>${esc(o.text)}</span></button>`).join('')}</div>` : '';
    let verdict = '';
    if (revealed) {
      if (q.type === 'choice') {
        if (!picked.length) verdict = '<span class="q-verdict is-shown">已看答案</span>';
        else verdict = picked.slice().sort().join(',') === ans.slice().sort().join(',') ? '<span class="q-verdict is-right">回答正确</span>' : '<span class="q-verdict is-wrong">回答错误</span>';
      } else verdict = '<span class="q-verdict is-shown">已显示参考答案</span>';
    }
    const answerHead = q.type === 'choice'
      ? `<div class="q-answer-line"><span class="q-a-label">标准答案</span><strong>${esc(ans.join('、'))}</strong>${verdict}</div><div class="q-answer-options">${ans.map(x => { const o = (q.options || []).find(xx => xx.key === x); return o ? `${esc(x)}. ${esc(o.text)}` : esc(x); }).join('<br>')}</div>`
      : `<div class="q-answer-line"><span class="q-a-label">参考答案</span>${verdict}</div><div class="q-subjective-answer">${esc(q.answer).replace(/\n/g, '<br>')}</div>`;
    const analysis = q.analysis ? `<div class="q-analysis"><div class="q-block-label">解析</div><p>${esc(q.analysis)}</p></div>` : '<div class="q-analysis is-empty"><div class="q-block-label">解析</div><p>原 PDF 未附此题解析，请直接对照“考点还原”和标准答案。</p></div>';
    const kps = (q.kps || []).length ? q.kps.map(k => `<button class="q-chip q-kp" type="button" data-qkp="${esc(k.chapterId)}:${k.hubIndex}" data-qkpname="${esc(k.name)}">${esc(k.name)}</button>`).join('') : '<span class="q-kp-empty">章级综合考点</span>';
    const lq = q.linkedQuote;
    const samePage = lq && (q.refPages || []).includes(lq.bookPage);
    const pageBtn = lq ? `<button class="page-link q-page-link" type="button" data-qpage="${esc(lq.quoteId)}" data-qpdf="${Number(lq.bookPage) + 21}" data-qpid="${q.id}" title="打开关联的教材原页并显示图谱原文高亮"><svg class="icon" aria-hidden="true"><use href="#i-page"/></svg> ${samePage ? '同页原文' : '关联原文'} p.${lq.bookPage} · 高亮</button>` : '';
    const revealLabel = q.type === 'choice' && ans.length > 1 && (state.quizDraft.get(q.id) || []).length && !revealed ? '提交答案' : (revealed ? '收起答案，再试一次' : '查看答案与解析');
    return `<article class="q-card q-${q.type}${revealed ? ' is-revealed' : ''}" id="q-${q.id}" data-qid="${q.id}" data-qkind="${q.type}">
      <header class="q-head"><span class="q-kind">${q.type === 'choice' ? '选择题' : '主观题'}</span><span class="q-num">第 ${q.num} 题</span><span class="q-chapters">${chaptersHtml}</span></header>
      <div class="q-kp-top"><span class="q-kp-label">关联知识点</span><div class="q-kp-list">${kps}</div></div>
      <h3 class="q-stem">${quizStemHtml(q)}</h3>
      ${opts}
      <div class="q-actions"><button class="btn btn-small q-reveal" type="button" data-qreveal="${q.id}">${revealLabel}</button>${q.type === 'choice' && ans.length > 1 && !revealed ? '<span class="q-multi-hint">多选题：可点选多项后提交</span>' : ''}</div>
      <div class="q-answer" ${revealed ? '' : 'hidden'}>
        ${answerHead}
        ${analysis}
        <div class="q-reference"><div class="q-block-label">考点还原 <span>来自原题 PDF</span></div><p>${esc(q.reference)}</p></div>
        <div class="q-source-actions">${pageBtn}<div class="q-source-right"><button class="btn btn-small q-open-graph" type="button" data-qgraph="${esc(q.chapters[0] || '')}">回图谱 →</button><button class="btn btn-small q-next-btn" type="button" data-qnext="1">下一题 →</button></div></div>
      </div>
    </article>`;
  }
  function renderQuizPager(pages) {
    const box = $('#quizPagination'); if (!box) return; box.innerHTML = '';
    const mk = (text, page, disabled, cls = '') => { const b = el('button', 'btn btn-small quiz-page-btn ' + cls, text); b.type = 'button'; b.disabled = disabled; b.dataset.quizPage = String(page); box.appendChild(b); };
    mk('← 上一题', state.quizPage - 1, !pages || state.quizPage <= 1);
    const info = el('span', 'quiz-page-info', pages ? `第 ${state.quizPage} / ${pages} 题` : '0 题'); box.appendChild(info);
    mk('下一题 →', state.quizPage + 1, !pages || state.quizPage >= pages);
    const rnd = el('button', 'btn btn-small btn-quiet quiz-random-btn', '随机一题'); rnd.type = 'button'; rnd.dataset.quizRandom = '1'; rnd.disabled = !pages; box.appendChild(rnd);
  }
  function updateQuizProgress() {
    const m = state.quizFiltered || [];
    const idx = m.length ? state.quizPage : 0;
    const pos = $('#quizPosition'); if (pos) pos.innerHTML = `${idx ? pad2(idx) : '00'}<small> / ${m.length}</small>`;
    const bar = $('#quizProgressBar'); if (bar) bar.style.width = `${m.length ? Math.max(idx, 1) / m.length * 100 : 0}%`;
    const seen = m.filter(q => state.quizRevealed.has(q.id)).length;
    const picked = m.filter(q => q.type === 'choice' && state.quizPicked.has(q.id));
    const right = picked.filter(q => { const ans = qLetters(q).slice().sort().join(','); const p = (state.quizPicked.get(q.id) || []).slice().sort().join(','); return ans === p; }).length;
    if ($('#quizSeen')) $('#quizSeen').textContent = String(seen);
    if ($('#quizCorrect')) $('#quizCorrect').textContent = String(right);
    if ($('#quizWrong')) $('#quizWrong').textContent = String(picked.length - right);
    const rc = $('#quizResultCount'); if (rc) rc.textContent = `匹配 ${m.length} 题 · 本次已看答案 ${state.quizRevealed.size} 题`;
  }
  function renderQuiz() {
    const holder = $('#quizList'); if (!holder) return;
    const qc = { all: QUESTIONS.length, choice: 0, subj: 0 }; QUESTIONS.forEach(q => { qc[q.type]++; });
    $('#quizTotalCount').textContent = String(qc.all); $('#quizChoiceCount').textContent = String(qc.choice); $('#quizSubjectiveCount').textContent = String(qc.subj);
    const tabs = $('#quizTypeTabs'); tabs.innerHTML = '';
    [['all', '全部', qc.all], ['choice', '选择题', qc.choice], ['subj', '主观题', qc.subj]].forEach(([key, label, n]) => {
      const b = el('button', 'quiz-kind-tab' + (state.quizType === key ? ' is-active' : ''), `${label} ${n}`); b.type = 'button'; b.dataset.quizType = key;
      b.addEventListener('click', () => { state.quizType = key; state.quizPage = 1; renderQuiz(); });
      tabs.appendChild(b);
    });
    quizChapterOptions(); quizHubOptions();
    const matches = QUESTIONS.filter(quizMatches);
    state.quizFiltered = matches;
    const pages = matches.length;
    if (state.quizPage > pages) state.quizPage = pages || 1; if (state.quizPage < 1) state.quizPage = 1;
    const shown = matches.slice(state.quizPage - 1, state.quizPage - 1 + QUIZ_PAGE_SIZE);
    holder.innerHTML = '';
    if (!matches.length) holder.innerHTML = '<div class="quiz-empty"><b>没有匹配的题。</b><span>换一个关键词，或清除章节 / 知识点筛选。</span></div>';
    else holder.innerHTML = shown.map(quizCard).join('');
    renderQuizPager(pages);
    updateQuizProgress();
  }
  function refreshQuizCard(qid) {
    const q = QUESTIONS.find(x => x.id === qid); const old = document.getElementById('q-' + qid); if (!q || !old) return;
    old.outerHTML = quizCard(q);
    updateQuizProgress();
  }
  function moveQuiz(delta) {
    const total = state.quizFiltered.length; if (!total) return;
    state.quizPage = Math.min(total, Math.max(1, state.quizPage + delta)); renderQuiz();
    const y = $('#viewQuiz').getBoundingClientRect().top + window.scrollY - 78; window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
  }
  function startQuizForChapter(cid) {
    state.quizType = 'all'; state.quizChapter = chapterById.has(cid) ? cid : 'all'; state.quizHub = 'all'; state.quizQuery = ''; state.quizPage = 1;
    const inp = $('#quizSearch'); if (inp) inp.value = '';
    go('quiz');
  }
  function bindQuizEvents() {
    const list = $('#quizList'); if (!list) return;
    list.addEventListener('click', ev => {
      const opt = ev.target.closest('.q-option');
      if (opt) {
        const qid = opt.dataset.qid; const q = QUESTIONS.find(x => x.id === qid); if (!q) return;
        const ans = qLetters(q);
        if (state.quizRevealed.has(qid)) return;
        if (ans.length === 1) { state.quizPicked.set(qid, [opt.dataset.qoption]); state.quizRevealed.add(qid); refreshQuizCard(qid); }
        else { const d = state.quizDraft.get(qid) || []; const at = d.indexOf(opt.dataset.qoption); if (at >= 0) d.splice(at, 1); else d.push(opt.dataset.qoption); state.quizDraft.set(qid, d); refreshQuizCard(qid); }
        return;
      }
      const kp = ev.target.closest('[data-qkp]'); if (kp) { const [cid, hi] = kp.dataset.qkp.split(':'); go('graph', { chapterId: cid, selection: 'hub:' + hi }); return; }
      const ch = ev.target.closest('[data-qchapter]'); if (ch) { go('graph', { chapterId: ch.dataset.qchapter }); return; }
      const gp = ev.target.closest('[data-qgraph]'); if (gp) { go('graph', { chapterId: gp.dataset.qgraph }); return; }
      const pg = ev.target.closest('[data-qpage]'); if (pg) { openPageModal(Number(pg.dataset.qpdf), pg.dataset.qpage); return; }
      const nxt = ev.target.closest('[data-qnext]'); if (nxt) { moveQuiz(1); return; }
      const rev = ev.target.closest('[data-qreveal]'); if (rev) {
        const qid = rev.dataset.qreveal; const q = QUESTIONS.find(x => x.id === qid); if (!q) return;
        if (state.quizRevealed.has(qid)) { state.quizRevealed.delete(qid); state.quizPicked.delete(qid); state.quizDraft.delete(qid); refreshQuizCard(qid); return; }
        const ans = qLetters(q);
        if (q.type === 'choice' && ans.length > 1) { const d = state.quizDraft.get(qid) || []; if (!d.length) { state.quizRevealed.add(qid); refreshQuizCard(qid); return; } state.quizPicked.set(qid, d.slice()); }
        state.quizRevealed.add(qid); refreshQuizCard(qid); return;
      }
    });
    $('#quizChapter').addEventListener('change', ev => { state.quizChapter = ev.target.value; state.quizHub = 'all'; state.quizPage = 1; renderQuiz(); });
    $('#quizHub').addEventListener('change', ev => { state.quizHub = ev.target.value; state.quizPage = 1; renderQuiz(); });
    let timer = null; $('#quizSearch').addEventListener('input', ev => { const v = ev.target.value; clearTimeout(timer); timer = setTimeout(() => { state.quizQuery = v; state.quizPage = 1; renderQuiz(); }, 140); });
    $('#quizClear').addEventListener('click', () => { state.quizType = 'all'; state.quizChapter = 'all'; state.quizHub = 'all'; state.quizQuery = ''; state.quizPage = 1; $('#quizSearch').value = ''; renderQuiz(); });
    $('#quizPagination').addEventListener('click', ev => {
      if (ev.target.closest('[data-quiz-random]')) { const m = state.quizFiltered; if (m.length > 1) { let at = state.quizPage - 1; while (at === state.quizPage - 1) at = Math.floor(Math.random() * m.length); state.quizPage = at + 1; renderQuiz(); } return; }
      const b = ev.target.closest('[data-quiz-page]'); if (!b || b.disabled) return; state.quizPage = Number(b.dataset.quizPage); renderQuiz(); const y = $('#viewQuiz').getBoundingClientRect().top + window.scrollY - 86; window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    });
  }

  // ---------- Navigation ----------
  function readHash() {
    const h = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (!h) return null;
    if (h === 'lecture') return { view: 'lecture' };
    if (h === 'terms') return { view: 'terms' };
    if (h === 'exam') return { view: 'exam' };
    if (h === 'quiz') return { view: 'quiz' };
    if (h === 'practice') return { view: 'practice' };
    if (h === 'index') return { view: 'index' };
    let m = h.match(/^(?:graph\/)?(ch\d{2})$/);
    if (m && chapterById.has(m[1])) return { view: 'graph', chapterId: m[1] };
    m = h.match(/^ch(\d{1,2})$/);
    if (m) { const id = `ch${pad2(Number(m[1]))}`; if (chapterById.has(id)) return { view: 'graph', chapterId: id }; }
    return null;
  }
  function setActiveNav(view) {
    $$('.nav-tab').forEach(b => { const on = b.dataset.view === view; b.classList.toggle('is-active', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
  }
  function applyRoute() {
    let route = readHash();
    if (!route) {
      if (location.hash && location.hash !== '#') history.replaceState(null, '', `${location.pathname}${location.search}#graph/${state.chapterId}`);
      else history.replaceState(null, '', `${location.pathname}${location.search}#graph/${state.chapterId}`);
      route = { view: 'graph', chapterId: state.chapterId };
    }
    if (route.view === 'graph') {
      const cid = route.chapterId || state.chapterId;
      if (cid !== state.chapterId || !state.currentChapter) {
        state.chapterId = cid;
        state.selected = null; state.revealed.clear();
        saveStored();
        state.openParts.add(chapterById.get(cid).part);
      }
      switchView('graph');
      renderTree();
      renderGraph();
    } else if (route.view === 'practice') {
      switchView('practice');
      if (state.practiceDeckScope !== state.practiceScope || !state.practiceDeck.length) {
        state.practiceDeckScope = state.practiceScope;
        rebuildDeck();
      }
      renderPractice();
    } else if (route.view === 'lecture') {
      switchView('lecture');
      renderLecture();
    } else if (route.view === 'terms') {
      switchView('terms');
      renderTerms();
    } else if (route.view === 'exam') {
      switchView('exam');
      renderExam();
    } else if (route.view === 'quiz') {
      switchView('quiz');
      renderQuiz();
    } else {
      switchView('index');
      renderIndex();
    }
  }
  function switchView(view) {
    state.view = view;
    $$('.view').forEach(v => v.classList.toggle('is-active', v.id === `view${view[0].toUpperCase()}${view.slice(1)}`));
    setActiveNav(view);
    closeRail();
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }
  function go(view, opts = {}) {
    if (view === 'graph') {
      const cid = chapterById.has(opts.chapterId) ? opts.chapterId : state.chapterId;
      state.pendingSelect = opts.selection || null;
      if (cid !== state.chapterId) { state.selected = null; state.revealed.clear(); }
      const target = `#graph/${cid}`;
      if (location.hash === target) { state.chapterId = cid; applyRoute(); } else { location.hash = target; }
    } else if (view === 'practice') {
      if (location.hash === '#practice') { state.view = 'practice'; renderPractice(); } else location.hash = '#practice';
    } else if (view === 'exam') {
      if (location.hash === '#exam') { state.view = 'exam'; renderExam(); } else location.hash = '#exam';
    } else if (view === 'quiz') {
      if (location.hash === '#quiz') { state.view = 'quiz'; renderQuiz(); } else location.hash = '#quiz';
    } else if (view === 'terms') {
      if (location.hash === '#terms') { state.view = 'terms'; renderTerms(); } else location.hash = '#terms';
    } else if (view === 'lecture') {
      if (location.hash === '#lecture') { state.view = 'lecture'; renderLecture(); } else location.hash = '#lecture';
    } else if (view === 'index') {
      if (location.hash === '#index') { state.view = 'index'; renderIndex(); } else location.hash = '#index';
    }
  }

  // ---------- Events ----------
  function bindEvents() {
    $$('.nav-tab').forEach(b => b.addEventListener('click', () => {
      const v = b.dataset.view;
      if (v === 'graph') go('graph', { chapterId: state.chapterId });
      else if (v === 'lecture') go('lecture');
      else if (v === 'terms') go('terms');
      else if (v === 'exam') go('exam');
      else if (v === 'quiz') go('quiz');
      else if (v === 'practice') startPractice(state.practiceScope || 'all');
      else go('index');
    }));
    $$('[data-go="graph"]').forEach(b => b.addEventListener('click', () => go('graph', { chapterId: state.chapterId })));
    $('#searchTrigger').addEventListener('click', openSearch);
    $('#termClozeToggle').addEventListener('click', () => { state.termCloze = !state.termCloze; renderTerms(); });
    $('#lectureExpandAll').addEventListener('click', () => $$('#lectureList details').forEach(d => { d.open = true; }));
    $('#lectureCollapseAll').addEventListener('click', () => $$('#lectureList details').forEach(d => { d.open = false; }));
    $('#lectureRedOnly').addEventListener('change', ev => { state.lectureRedOnly = ev.target.checked; $('#lectureList').classList.toggle('is-red-only', state.lectureRedOnly); });
    $$('.lec-source-tab').forEach(b => b.addEventListener('click', () => { state.lectureSource = b.dataset.lectureSource; applyLectureSource(); }));
    $('#infoTrigger').addEventListener('click', () => { const c = DATA.counts; $('#infoCounts').textContent = `本图谱共收录 ${c.chapters} 章、${c.hubs} 个节点、${c.quotes} 条图谱原文、${c.terms} 条名词解释，以及《最后两节课·红字版》${c.lectureChapters} 章、${c.lectureBlocks} 段课堂原文和 ${c.notesPages} 页笔记总结速记；题库共 ${QUESTIONS.length} 道（${QB.meta.choice || 0} 道选择题、${QB.meta.subjective || 0} 道主观题）；合计引用 ${c.pages} 个教材书页。原页查看器可在教材 p.1–${PDF_LAST_PAGE - 21} 之间连续前后翻页；${c.fixes || 0} 处转换误识已对照原书页图修正。`; openModal('infoModal'); });
    $$('[data-close-modal]').forEach(b => b.addEventListener('click', closeModals));
    $('#railScrim').addEventListener('click', closeRail);
    $('#railClose').addEventListener('click', closeRail);
    $('#openRail').addEventListener('click', openRail);

    $('#prevChapter').addEventListener('click', () => { const ch = chapterById.get(state.chapterId); if (ch && ch.num > 1) go('graph', { chapterId: chapters[ch.num - 2].id }); });
    $('#nextChapter').addEventListener('click', () => { const ch = chapterById.get(state.chapterId); if (ch && ch.num < chapters.length) go('graph', { chapterId: chapters[ch.num].id }); });
    $('#masteredBtn').addEventListener('click', () => {
      const cid = state.chapterId, ch = chapterById.get(cid);
      if (state.mastered.has(cid)) { state.mastered.delete(cid); showToast(`已取消：${ch.short}`); } else { state.mastered.add(cid); showToast(`已掌握：${ch.short}`); }
      saveStored(); updateProgressUI(); renderTree(); updateChapterHead(state.currentChapter);
    });
    $('#practiceHereBtn').addEventListener('click', () => startPractice(state.chapterId));
    $('#quizHereBtn').addEventListener('click', () => startQuizForChapter(state.chapterId));
    $('#clozeToggle').addEventListener('click', () => {
      state.cloze = !state.cloze; state.revealed.clear();
      if (state.cloze && state.selected && state.nodeMap.get(state.selected)?.type === 'leaf') state.revealed.add(state.nodeMap.get(state.selected).qid);
      updateClozeUI(); applySelectionClasses();
    });

    const world = $('#graphWorld');
    world.addEventListener('click', ev => {
      const node = ev.target.closest('[data-node-key]'); if (!node) { clearSelection(); return; }
      const key = node.dataset.nodeKey;
      const info = state.nodeMap.get(key);
      if (info && info.type === 'center') { clearSelection(); return; }
      selectNode(key);
    });
    $('#excerptPanel').addEventListener('click', ev => {
      const leaf = ev.target.closest('[data-leaf-id]'); if (leaf) selectNode(`leaf:${leaf.dataset.leafId}`);
      const page = ev.target.closest('.page-link'); if (page) { ev.stopPropagation(); openPageModal(Number(page.dataset.page), page.dataset.quote || ''); }
    });
    $('#hubTabs').addEventListener('click', ev => { const chip = ev.target.closest('[data-hub]'); if (chip) selectNode(chip.dataset.hub); });

    // search modal
    const si = $('#searchInput');
    si.addEventListener('input', () => renderSearch(si.value));
    $('#searchModal').addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { const first = $('#searchResults .search-result'); if (first) first.click(); }
      if (ev.key === 'ArrowDown') { ev.preventDefault(); const first = $('#searchResults .search-result'); if (first) first.focus(); }
    });
    $('#searchResults').addEventListener('keydown', ev => {
      if (!['ArrowDown', 'ArrowUp'].includes(ev.key)) return;
      ev.preventDefault();
      const items = $$('.search-result');
      const at = items.indexOf(document.activeElement); const next = ev.key === 'ArrowDown' ? Math.min(items.length - 1, at + 1) : Math.max(0, at - 1);
      if (items[next]) items[next].focus();
    });

    // practice
    $('#flashcard').addEventListener('click', togglePracticeFlip);
    $('#flashcard').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); togglePracticeFlip(); } });
    $('#flipCardBtn').addEventListener('click', togglePracticeFlip);
    $('#practicePrev').addEventListener('click', () => movePractice(-1));
    $('#practiceNext').addEventListener('click', () => movePractice(1));
    $('#shufflePractice').addEventListener('click', () => { state.practiceDeck = shuffle(state.practiceDeck); state.practicePos = 0; state.practiceFlipped = false; renderPracticeCard(); showToast('已重新洗牌'); });
    $('#knownCardBtn').addEventListener('click', markPracticeKnown);

    // index
    $('#indexParts').addEventListener('click', ev => { const c = ev.target.closest('[data-index-chapter]'); if (c) go('graph', { chapterId: c.dataset.indexChapter }); });
    bindQuizEvents();

    // reset
    $('#resetProgress').addEventListener('click', () => {
      if (!window.confirm('确定清除本机的已掌握章节与已记住原文记录吗？')) return;
      state.mastered.clear(); state.known.clear(); state.practiceScope = 'all'; state.practiceDeck = []; state.practiceDeckScope = null; state.practiceFlipped = false;
      saveStored(); updateProgressUI(); renderTree(); renderIndex(); showToast('本机学习记录已清除');
    });

    // page modal zoom / back
    $('#pageZoomBtn').addEventListener('click', () => {
      const sc = $('#pageScroll'); const on = !sc.classList.contains('is-zoomed'); sc.classList.toggle('is-zoomed', on);
      $('#pageZoomBtn').setAttribute('aria-pressed', on ? 'true' : 'false'); $('#pageZoomBtn').lastChild.textContent = on ? '还原' : '放大';
      requestAnimationFrame(() => requestAnimationFrame(scrollToPageHighlight));
    });
    $('#pageBackBtn').addEventListener('click', closeModals);
    $('#pagePrevBtn').addEventListener('click', () => turnPage(-1));
    $('#pageNextBtn').addEventListener('click', () => turnPage(1));
    $('#pageOriginBtn').addEventListener('click', () => { if (state.pageContext) showPage(state.pageContext.sourcePdfPage); });

    // global keyboard
    document.addEventListener('keydown', ev => {
      const tag = (ev.target && ev.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || ev.target?.isContentEditable;
      if (ev.key === 'Escape') {
        if (anyModalOpen()) closeModals(); else if (document.body.classList.contains('rail-open')) closeRail();
        return;
      }
      if (!$('#pageModal').hidden) {
        if (ev.key === 'ArrowLeft') { ev.preventDefault(); turnPage(-1); return; }
        if (ev.key === 'ArrowRight') { ev.preventDefault(); turnPage(1); return; }
      }
      if (ev.key === '/' && !typing && !anyModalOpen()) { ev.preventDefault(); openSearch(); return; }
      if (state.view === 'practice' && !typing && !anyModalOpen()) {
        if (ev.key === 'ArrowRight') { ev.preventDefault(); movePractice(1); }
        else if (ev.key === 'ArrowLeft') { ev.preventDefault(); movePractice(-1); }
        else if (ev.key === ' ' && !ev.target.closest('button')) { ev.preventDefault(); togglePracticeFlip(); }
      }
      if (state.view === 'quiz' && !typing && !anyModalOpen() && !ev.target.closest('select,input')) {
        if (ev.key === 'ArrowRight') { ev.preventDefault(); moveQuiz(1); }
        else if (ev.key === 'ArrowLeft') { ev.preventDefault(); moveQuiz(-1); }
      }
      if (state.view === 'graph' && !typing && !anyModalOpen() && ['ArrowLeft', 'ArrowRight'].includes(ev.key) && ev.altKey) {
        ev.preventDefault(); const ch = state.currentChapter;
        if (ev.key === 'ArrowLeft' && ch.num > 1) go('graph', { chapterId: chapters[ch.num - 2].id });
        if (ev.key === 'ArrowRight' && ch.num < chapters.length) go('graph', { chapterId: chapters[ch.num].id });
      }
    });

    window.addEventListener('hashchange', applyRoute);
    let resizeRaf = null;
    window.addEventListener('resize', () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => { resizeRaf = null; if (state.view === 'graph' && state.currentChapter) layoutGraph(); });
    });
  }

  // ---------- Boot ----------
  function boot() {
    $('#statHubs').textContent = TOTAL_HUBS;
    $('#statQuotes').textContent = TOTAL_QUOTES;
    $('#statTerms').textContent = TERMS.length;
    // chapterNum is needed on practice masks
    chapters.forEach(c => { ALL_QUOTES.forEach(q => { if (q.chapterId === c.id) q.chapterNum = c.num; }); });
    renderTree(); updateProgressUI(); bindEvents();
    if (!readHash()) history.replaceState(null, '', `${location.pathname}${location.search}#graph/${state.chapterId}`);
    applyRoute();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
