/* AST Library — premium reader: themes, font size, RTL, bookmarks, progress.
   External sources: novels can live on Google Drive or a direct URL.
   Privacy: the novel JSON stores ONLY a Drive file ID (never a full URL).
   This script builds the Google API request at runtime, so readers only ever
   see read.html?id=xyz — the Drive location never appears in page HTML,
   and readers are never redirected to Drive. */
(function(){
  'use strict';
  var AN = window.ASTLibrary, Site = null;

  /* ------------------------------------------------------------------
     DRIVE_API_KEY — Luffy: paste your Google Drive API key here.
     Free: Google Cloud Console → enable "Google Drive API" →
     Credentials → Create API key. Restrict the key to the Drive API
     and to your domain (ast-novels.vercel.app).
     Only needed for novels whose source is a Google Drive file.
     Drive share setting must be "Anyone with the link".
  ------------------------------------------------------------------ */
  var DRIVE_API_KEY = '';

  var PDFJS_LIBS = [
    { js: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js' },
    { js: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js' }
  ];

  var store = {
    get: function(k, d){ try{ var v = localStorage.getItem('astnovels_' + k); return v == null ? d : JSON.parse(v); }catch(e){ return d; } },
    set: function(k, v){ try{ localStorage.setItem('astnovels_' + k, JSON.stringify(v)); }catch(e){} }
  };

  function para(text){
    return String(text || '').split(/\n\s*\n/).map(function(p){
      return '<p>' + AN.esc(p.trim()).replace(/\n/g, '<br>') + '</p>';
    }).join('');
  }

  /* ---------- external sources ---------- */
  function loadPdfJs(){
    return new Promise(function(resolve, reject){
      if(window.pdfjsLib) return resolve(window.pdfjsLib);
      var libs = PDFJS_LIBS.slice();
      function attempt(){
        var lib = libs.shift();
        if(!lib) return reject(new Error('pdfjs-load'));
        var s = document.createElement('script');
        s.src = lib.js;
        s.onload = function(){
          try{ window.pdfjsLib.GlobalWorkerOptions.workerSrc = lib.worker; }catch(e){}
          resolve(window.pdfjsLib);
        };
        s.onerror = function(){ s.remove(); attempt(); };
        document.head.appendChild(s);
      }
      attempt();
    });
  }

  function isPdfBytes(buf){
    var b = new Uint8Array(buf.slice(0, 5));
    return b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46; // %PDF
  }

  /* Split plain text into chapters on common headings; fallback: one chapter. */
  function textToChapters(text, fallbackTitle){
    var t = String(text || '').replace(/\r\n?/g, '\n');
    // strip obvious boilerplate headers
    t = t.replace(/^[\s\S]{0,2000}?(\n\n(?=[A-Z]))/, function(m){ return m; });
    var lines = t.split('\n');
    var chs = [], cur = null;
    var headRe = /^\s*(chapter|ch\.?|باب|حصہ)\s*[\dIVXLC]+.*$/i;
    lines.forEach(function(ln){
      if(headRe.test(ln) && ln.trim().length < 80){
        if(cur) chs.push(cur);
        cur = { title: ln.trim(), text: '' };
      } else if(cur){
        cur.text += ln + '\n';
      } else {
        if(!cur) cur = { title: fallbackTitle, text: '' };
        cur.text += ln + '\n';
      }
    });
    if(cur) chs.push(cur);
    chs = chs.filter(function(c){ return c.text.trim().length > 0; });
    if(!chs.length) chs = [{ title: fallbackTitle, text: t }];
    chs.forEach(function(c){ c.text = c.text.replace(/\n{3,}/g, '\n\n').trim(); });
    return chs;
  }

  function maybeJsonChapters(text){
    try{
      var o = JSON.parse(text);
      if(o && Array.isArray(o.chapters) && o.chapters.length) return o.chapters;
    }catch(e){}
    return null;
  }

  /* Resolve a novel's external source -> {kind:'text', chapters} or {kind:'pdf', data}. */
  function resolveSource(n){
    var src = n.source;
    if(!src || !src.provider) return Promise.resolve(null);
    var url, label;
    if(src.provider === 'gdrive'){
      if(!DRIVE_API_KEY) return Promise.reject(new Error('nodrivekey'));
      // NOTE: only the file ID is stored; the full request URL is built here at runtime.
      url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(src.fileId) +
            '?alt=media&key=' + encodeURIComponent(DRIVE_API_KEY);
      label = 'Google Drive';
    } else if(src.provider === 'url'){
      url = src.url;
      label = 'linked file';
    } else if(src.provider === 'supabase_pdf'){
      // PDF/TXT uploaded to the Supabase "books" bucket via the admin panel.
      url = (window.ASTSupa ? window.ASTSupa.publicUrl('books', src.path) : src.path);
      label = 'library file';
    } else {
      return Promise.resolve(null);
    }
    return fetch(url).then(function(r){
      if(!r.ok) throw new Error('fetch-' + r.status);
      var ct = (r.headers.get('content-type') || '').toLowerCase();
      if(ct.indexOf('pdf') !== -1){
        return r.arrayBuffer().then(function(buf){ return { kind: 'pdf', data: buf }; });
      }
      // peek at bytes to detect PDF even when content-type lies
      return r.arrayBuffer().then(function(buf){
        if(isPdfBytes(buf)) return { kind: 'pdf', data: buf };
        var text = new TextDecoder('utf-8').decode(buf);
        var jc = maybeJsonChapters(text);
        if(jc) return { kind: 'text', chapters: jc };
        return { kind: 'text', chapters: textToChapters(text, n.title) };
      });
    }).catch(function(err){
      if(err.message === 'nodrivekey' || err.message === 'pdfjs-load') throw err;
      throw new Error('source-unreachable');
    });
  }

  function sourceErrorHTML(n){
    var msg;
    if(!DRIVE_API_KEY && n.source && n.source.provider === 'gdrive'){
      msg = 'This novel is hosted on Google Drive and needs a Drive API key to load inside the reader. ' +
            'The site owner can add one in <code>js/reader.js</code> (see the Publishing guide in the admin panel).';
    } else {
      msg = 'This novel could not be loaded from its external source right now. ' +
            'Check your connection and try again. (The file must be shared as “Anyone with the link”.)';
    }
    return '<div class="empty-state"><div class="big">Could not load this novel</div><p>' + msg + '</p>' +
      '<p style="margin-top:18px"><a class="btn btn-ghost" href="novel.html?id=' + AN.esc(n.slug) + '">Back to novel</a></p></div>';
  }

  document.addEventListener('DOMContentLoaded', function(){
    Site = window.ASTLibrarySite;
    var root = document.getElementById('readerRoot');
    if(!root) return;
    var slug = new URLSearchParams(location.search).get('id');
    if(!slug){ location.href = 'library.html'; return; }
    var startCh = parseInt(new URLSearchParams(location.search).get('ch') || '0', 10) || 0;
    root.innerHTML = '<div class="empty-state"><div class="big">Opening…</div><p>Preparing your book.</p></div>';
    if(!Site || !Site.loadNovel){
      root.innerHTML = '<div class="empty-state"><div class="big">Could not open this novel</div><p>Please refresh the page.</p><p style="margin-top:18px"><a class="btn" href="read.html?id=' + encodeURIComponent(slug) + '&ch=' + startCh + '">Try again</a></p></div>';
      return;
    }
    Site.loadNovel(slug).then(function(n){
      var u0 = n.language === 'ur';
      // loading indicator while external sources resolve
      root.innerHTML = '<div class="empty-state"><div class="big">Opening…</div><p>Preparing your book.</p></div>';
      return resolveSource(n).then(function(ext){
        if(ext && ext.kind === 'pdf'){
          startPdfReader(n, ext.data);
          return;
        }
        if(ext && ext.kind === 'text'){
          n = Object.assign({}, n, { chapters: ext.chapters });
        }
        startTextReader(n);
      }, function(err){
        root.innerHTML = sourceErrorHTML(n);
      });
    }).catch(function(){
      root.innerHTML = '<div class="empty-state"><div class="big">Could not open this novel</div><p>Check your connection and try again.</p><p style="margin-top:18px"><a class="btn" href="read.html?id=' + encodeURIComponent(slug) + '&ch=' + startCh + '">Try again</a> <a class="btn btn-ghost" href="library.html">Back to library</a></p></div>';
    });
  });

  /* ================= copy protection (AST Library) =================
   Deterrent only: screenshots cannot be fully blocked on the web.
   NOTE: this disables the quote-share feature (it needs text selection).
   The chapter body (#rBody .prose) cannot be selected, copied, or
   right-clicked; copy/cut keyboard shortcuts are blocked there too. */
function installCopyProtection(root){
  if(!root || root.__cp) return;
  root.__cp = true;
  ['contextmenu','copy','cut','selectstart','dragstart'].forEach(function(ev){
    root.addEventListener(ev, function(e){ e.preventDefault(); });
  });
  root.addEventListener('keydown', function(e){
    if((e.ctrlKey || e.metaKey) &&
       ['c','x','a','s','p','u'].indexOf((e.key || '').toLowerCase()) !== -1){
      e.preventDefault();
    }
  });
}

/* ================= text-mode reader (native chapters) ================= */
  function startTextReader(n){
    var root = document.getElementById('readerRoot');
    root.innerHTML = '';
    var slug = n.slug;
    var params = new URLSearchParams(location.search);
    var startCh = parseInt(params.get('ch') || '0', 10) || 0;
    var u = n.language === 'ur';
    var ch = Math.min(Math.max(startCh, 0), n.chapters.length - 1);
    var theme = store.get('reader_theme', 'day');
    var fsize = store.get('reader_font', 19);
    /* 4 reading themes: light(day) / sepia / dark / night-black(night). Stored values stay compatible. */
    var THEMES = ['day', 'sepia', 'dark', 'night'];
    if(THEMES.indexOf(theme) === -1) theme = 'day';
    /* line spacing: compact → normal → relaxed */
    var LH_STEPS = [1.6, 1.9, 2.2];
    var LH_NAMES = { '1.6': 'Compact', '1.9': 'Normal', '2.2': 'Relaxed' };
    var lh = store.get('reader_lineheight', 1.9);
    if(LH_STEPS.indexOf(lh) === -1) lh = 1.9;

      /* reader shell */
      var shell = document.createElement('div');
      shell.className = 'reader';
      shell.setAttribute('data-theme', theme);
      shell.innerHTML =
        '<div class="progress-track" id="rProg"></div>' +
        '<div class="reader-bar"><div class="reader-bar-inner">' +
          '<a class="back" href="novel.html?id=' + AN.esc(n.slug) + '">&larr; <span>Novel</span></a>' +
          '<div class="r-title" id="rTitle"></div>' +
          '<div class="reader-tools">' +
            '<button class="tool-btn" id="tMinus" aria-label="Smaller text" title="Smaller text">A&minus;</button>' +
            '<button class="tool-btn" id="tPlus" aria-label="Larger text" title="Larger text">A+</button>' +
            '<button class="tool-btn" id="tLH" aria-label="Line spacing" title="Line spacing">&#8801;</button>' +
            '<span class="tsep" aria-hidden="true"></span>' +
            '<button class="tool-btn" id="tDay" aria-label="Light theme" title="Light">&#9728;</button>' +
            '<button class="tool-btn" id="tSepia" aria-label="Sepia theme" title="Sepia">&#9696;</button>' +
            '<button class="tool-btn" id="tDark" aria-label="Dark theme" title="Dark">&#9790;</button>' +
            '<button class="tool-btn" id="tNight" aria-label="Night black theme" title="Night black">&#11035;</button>' +
            '<span class="tsep" aria-hidden="true"></span>' +
            '<button class="tool-btn" id="tListen" aria-label="Listen to this chapter" title="Listen to this chapter">&#9654; Listen</button>' +
            '<button class="tool-btn" id="tRate" aria-label="Narration speed" title="Narration speed">1&times;</button>' +
            '<button class="tool-btn" id="tFind" aria-label="Find in chapter" title="Find in chapter">&#8981;</button>' +
            (u ? '<button class="tool-btn" id="tUrduFont" aria-label="Urdu typeface" title="Urdu typeface: Nastaliq / Naskh">Nastaliq</button>' : '') +
            '<span class="tsep" aria-hidden="true"></span>' +
            '<select class="tool-btn" id="chSel" aria-label="Choose chapter"></select>' +
          '</div>' +
        '</div></div>' +
        '<div class="findbar" id="findBar" hidden>' +
          '<input id="findInput" type="search" placeholder="Find in this chapter…" aria-label="Find in chapter" autocomplete="off">' +
          '<span class="find-count" id="findCount"></span>' +
          '<button class="tool-btn" id="findPrev" aria-label="Previous match" title="Previous match">&uarr;</button>' +
          '<button class="tool-btn" id="findNext" aria-label="Next match" title="Next match">&darr;</button>' +
          '<button class="tool-btn" id="findClose" aria-label="Close find" title="Close">&times;</button>' +
        '</div>' +
        '<div class="reader-body" id="rBody"></div>' +
        '<div class="reader-nav" id="rNav"></div>' +
        '<button class="bookmark-fab" id="bmFab" aria-label="Bookmark this chapter" title="Bookmark this chapter">☆</button>';
      root.appendChild(shell);
      document.body.classList.add('reader-page');
      installCopyProtection(shell.querySelector('#rBody'));

      var body = shell.querySelector('#rBody'),
          title = shell.querySelector('#rTitle'),
          nav = shell.querySelector('#rNav'),
          prog = shell.querySelector('#rProg'),
          fab = shell.querySelector('#bmFab'),
          sel = shell.querySelector('#chSel');

      /* chapter dropdown (with per-chapter reading time) */
      var P0 = window.ASTPlatform;
      function chWords(i){
        return String((n.chapters[i] && n.chapters[i].text) || '').trim().split(/\s+/).filter(Boolean).length;
      }
      sel.innerHTML = n.chapters.map(function(c, i){
        var t = P0 ? ' — ' + P0.fmtShortTime(P0.readTimeMin(chWords(i), n.language)) : '';
        return '<option value="' + i + '">Ch. ' + (i + 1) + ' — ' + AN.esc((c.title || '').slice(0, 32)) + t + '</option>';
      }).join('');
      sel.value = String(ch);
      sel.addEventListener('change', function(){ go(parseInt(sel.value, 10)); });

      function paintTheme(){
        shell.setAttribute('data-theme', theme);
        [['tDay','day'],['tSepia','sepia'],['tDark','dark'],['tNight','night']].forEach(function(p){
          shell.querySelector('#' + p[0]).classList.toggle('on', theme === p[1]);
        });
      }
      function paintFont(){ body.style.fontSize = fsize + 'px'; }
      function paintLH(){
        shell.style.setProperty('--rlh', lh);
        shell.querySelector('#tLH').title = 'Line spacing: ' + (LH_NAMES[lh] || 'Normal');
      }

      shell.querySelector('#tMinus').addEventListener('click', function(){ fsize = Math.max(14, fsize - 2); store.set('reader_font', fsize); paintFont(); });
      shell.querySelector('#tPlus').addEventListener('click', function(){ fsize = Math.min(28, fsize + 2); store.set('reader_font', fsize); paintFont(); });
      shell.querySelector('#tLH').addEventListener('click', function(){
        lh = LH_STEPS[(LH_STEPS.indexOf(lh) + 1) % LH_STEPS.length];
        store.set('reader_lineheight', lh); paintLH();
      });

      /* ---------- Urdu typeface: Nastaliq (default) vs Naskh ---------- */
      var urdufont = store.get('reader_urdufont', 'nastaliq');
      if(urdufont !== 'naskh') urdufont = 'nastaliq';
      function paintUrduFont(){
        var prose = body.querySelector('.prose.urdu');
        if(prose) prose.setAttribute('data-uf', urdufont);
        var b = shell.querySelector('#tUrduFont');
        if(b){
          b.textContent = urdufont === 'naskh' ? 'Naskh' : 'Nastaliq';
          b.title = 'Urdu typeface: ' + (urdufont === 'naskh' ? 'Naskh (plain)' : 'Nastaliq (calligraphic)');
          b.classList.toggle('on', urdufont === 'naskh');
        }
      }
      var ufBtn = shell.querySelector('#tUrduFont');
      if(ufBtn){
        ufBtn.addEventListener('click', function(){
          urdufont = (urdufont === 'naskh') ? 'nastaliq' : 'naskh';
          store.set('reader_urdufont', urdufont);
          paintUrduFont();
        });
      }

      /* ---------- find in chapter ---------- */
      var findBar = shell.querySelector('#findBar'),
          findInput = shell.querySelector('#findInput'),
          findCount = shell.querySelector('#findCount'),
          findIdx = -1, findHits = [];
      function findClear(){
        body.querySelectorAll('mark.find-hit').forEach(function(mk){
          var t = document.createTextNode(mk.textContent);
          mk.parentNode.replaceChild(t, mk);
        });
        // merge adjacent text nodes left behind
        body.normalize();
        findHits = []; findIdx = -1;
        findCount.textContent = '';
      }
      function findGo(d){
        if(!findHits.length) return;
        findIdx = (findIdx + d + findHits.length) % findHits.length;
        findHits.forEach(function(h, i){ h.classList.toggle('cur', i === findIdx); });
        try{
          findHits[findIdx].scrollIntoView({block: 'center', behavior: 'smooth'});
        }catch(e){
          try{ findHits[findIdx].scrollIntoView({block: 'center'}); }catch(e2){}
        }
        findCount.textContent = (findIdx + 1) + ' / ' + findHits.length;
      }
      function findRun(){
        findClear();
        var q = findInput.value;
        if(!q || q.length < 2) return;
        var prose = body.querySelector('.prose');
        if(!prose) return;
        var ql = q.toLowerCase();
        var walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT, null, false);
        var nodes = [], tn;
        while((tn = walker.nextNode())){ nodes.push(tn); }
        nodes.forEach(function(node){
          var text = node.nodeValue, tl = text.toLowerCase(), out = [], pos = 0, ix;
          while((ix = tl.indexOf(ql, pos)) !== -1){
            if(ix > pos) out.push(document.createTextNode(text.slice(pos, ix)));
            var mk = document.createElement('mark');
            mk.className = 'find-hit';
            mk.textContent = text.slice(ix, ix + q.length);
            out.push(mk);
            pos = ix + q.length;
          }
          if(out.length){
            if(pos < text.length) out.push(document.createTextNode(text.slice(pos)));
            var frag = document.createDocumentFragment();
            out.forEach(function(x){ frag.appendChild(x); });
            node.parentNode.replaceChild(frag, node);
          }
        });
        findHits = Array.prototype.slice.call(prose.querySelectorAll('mark.find-hit'));
        if(findHits.length){
          findIdx = -1;
          findGo(1);
        } else {
          findCount.textContent = '0 found';
        }
      }
      function findOpen(){
        findBar.hidden = false;
        setTimeout(function(){ findInput.focus(); }, 30);
      }
      function findClose(){
        findBar.hidden = true;
        findInput.value = '';
        findClear();
      }
      shell.querySelector('#tFind').addEventListener('click', function(){
        if(findBar.hidden) findOpen(); else findClose();
      });
      shell.querySelector('#findClose').addEventListener('click', findClose);
      shell.querySelector('#findNext').addEventListener('click', function(){ findGo(1); });
      shell.querySelector('#findPrev').addEventListener('click', function(){ findGo(-1); });
      var findDeb = null;
      findInput.addEventListener('input', function(){
        if(findDeb) clearTimeout(findDeb);
        findDeb = setTimeout(findRun, 220);
      });
      findInput.addEventListener('keydown', function(e){
        if(e.key === 'Enter'){ e.preventDefault(); findGo(e.shiftKey ? -1 : 1); }
        if(e.key === 'Escape'){ findClose(); }
      });
      shell.querySelector('#tDay').addEventListener('click', function(){ theme = 'day'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tSepia').addEventListener('click', function(){ theme = 'sepia'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tDark').addEventListener('click', function(){ theme = 'dark'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tNight').addEventListener('click', function(){ theme = 'night'; store.set('reader_theme', theme); paintTheme(); });

      /* bookmarks: {slug: [chIdx,...]} */
      function getBM(){ return store.get('bookmarks', {}); }
      function paintFab(){
        var on = (getBM()[slug] || []).indexOf(ch) !== -1;
        fab.classList.toggle('saved', on);
        fab.textContent = on ? '★' : '☆';
      }
      fab.addEventListener('click', function(){
        var b = getBM(); b[slug] = b[slug] || [];
        var ix = b[slug].indexOf(ch);
        if(ix === -1) b[slug].push(ch); else b[slug].splice(ix, 1);
        store.set('bookmarks', b); paintFab();
      });

      /* ---------- read aloud (Web Speech API, sentence by sentence) ---------- */
      var tts = { state: 'idle', idx: 0, rate: 1, spans: [] };
      var TTS_RATES = [1, 1.25, 1.5, 0.75];
      function ttsSupported(){ return ('speechSynthesis' in window) && ('SpeechSynthesisUtterance' in window); }
      function ttsPickVoice(){
        try{
          var vs = window.speechSynthesis.getVoices() || [];
          var want = u ? 'ur' : 'en';
          for(var i = 0; i < vs.length; i++){
            if(String(vs[i].lang || '').toLowerCase().indexOf(want) === 0) return vs[i];
          }
        }catch(e){}
        return null;
      }
      function ttsClearHL(){
        var on = body.querySelectorAll('.tts-s.on');
        for(var i = 0; i < on.length; i++) on[i].classList.remove('on');
      }
      function ttsStop(){
        try{ window.speechSynthesis.cancel(); }catch(e){}
        tts.state = 'idle'; tts.idx = 0;
        ttsClearHL();
        paintListen();
      }
      function ttsSpeak(i){
        var spans = tts.spans;
        if(i >= spans.length){ ttsStop(); return; }
        tts.idx = i;
        ttsClearHL();
        var sp = spans[i];
        sp.classList.add('on');
        try{
          var r = sp.getBoundingClientRect();
          if(r.top < 90 || r.bottom > window.innerHeight - 90) sp.scrollIntoView({block: 'center'});
        }catch(e){}
        var ut;
        try{ ut = new SpeechSynthesisUtterance(sp.textContent); }
        catch(e){ ttsStop(); return; }
        ut.lang = u ? 'ur-PK' : 'en-US';
        ut.rate = tts.rate;
        var v = ttsPickVoice();
        if(v) ut.voice = v;
        ut.onend = function(){ if(tts.state === 'playing') ttsSpeak(i + 1); };
        ut.onerror = function(){ if(tts.state === 'playing') ttsSpeak(i + 1); };
        try{ window.speechSynthesis.speak(ut); }catch(e){ ttsStop(); }
      }
      function ttsToggle(){
        if(!ttsSupported()) return;
        if(tts.state === 'playing'){
          try{ window.speechSynthesis.pause(); }catch(e){}
          tts.state = 'paused'; paintListen(); return;
        }
        if(tts.state === 'paused'){
          try{ window.speechSynthesis.resume(); }catch(e){}
          tts.state = 'playing'; paintListen(); return;
        }
        try{ window.speechSynthesis.cancel(); }catch(e){}
        tts.spans = Array.prototype.slice.call(body.querySelectorAll('.tts-s'));
        if(!tts.spans.length) return;
        tts.state = 'playing';
        paintListen();
        ttsSpeak(0);
      }
      function paintListen(){
        var b = shell.querySelector('#tListen');
        if(!b) return;
        b.classList.toggle('on', tts.state !== 'idle');
        b.innerHTML = tts.state === 'playing' ? '&#10074;&#10074; Pause'
          : (tts.state === 'paused' ? '&#9654; Resume' : '&#9654; Listen');
      }
      var listenBtn = shell.querySelector('#tListen'),
          rateBtn = shell.querySelector('#tRate');
      if(!ttsSupported()){
        listenBtn.style.display = 'none';
        rateBtn.style.display = 'none';
      } else {
        if('onvoiceschanged' in window.speechSynthesis){
          window.speechSynthesis.onvoiceschanged = function(){};
        }
        listenBtn.addEventListener('click', ttsToggle);
        rateBtn.addEventListener('click', function(){
          tts.rate = TTS_RATES[(TTS_RATES.indexOf(tts.rate) + 1) % TTS_RATES.length];
          rateBtn.textContent = tts.rate + '×';
          if(tts.state === 'playing' || tts.state === 'paused'){
            var i = tts.idx;
            try{ window.speechSynthesis.cancel(); }catch(e){}
            tts.state = 'playing';
            paintListen();
            ttsSpeak(i);
          }
        });
        window.addEventListener('pagehide', ttsStop);
      }

      /* ---------- quote cards: select text -> floating button -> 1080x1080 canvas card ---------- */
      var quoteFab = null;
      function quoteHideFab(){
        if(quoteFab){ quoteFab.remove(); quoteFab = null; }
      }
      function quoteSelection(){
        var sel = window.getSelection();
        if(!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
        var text = sel.toString().replace(/\s+/g, ' ').trim();
        if(text.length < 12 || text.length > 600) return null;
        var node = sel.anchorNode;
        if(!node) return null;
        var el = (node.nodeType === 1) ? node : node.parentElement;
        if(!el || !el.closest || !el.closest('.prose')) return null;
        var r = sel.getRangeAt(0).getBoundingClientRect();
        if(!r || (r.width === 0 && r.height === 0)) return null;
        return { text: text, rect: r };
      }
      function quoteShowFab(){
        var q = quoteSelection();
        if(!q){ quoteHideFab(); return; }
        if(!quoteFab){
          quoteFab = document.createElement('button');
          quoteFab.type = 'button';
          quoteFab.className = 'quote-fab';
          quoteFab.textContent = 'Share quote';
          quoteFab.setAttribute('aria-label', 'Share this quote as an image');
          quoteFab.addEventListener('mousedown', function(e){ e.preventDefault(); });
          quoteFab.addEventListener('click', function(e){
            e.preventDefault();
            var qq = quoteSelection();
            quoteHideFab();
            if(qq) quoteOpenModal(qq.text);
          });
          document.body.appendChild(quoteFab);
        }
        var r = q.rect;
        quoteFab.style.top = Math.max(8, r.top - 52) + 'px';
        quoteFab.style.left = Math.max(8, Math.min(window.innerWidth - 150, r.left + r.width / 2 - 70)) + 'px';
      }
      document.addEventListener('selectionchange', function(){
        // debounce lightly so the button doesn't flicker while dragging
        if(quoteShowFab._t) clearTimeout(quoteShowFab._t);
        quoteShowFab._t = setTimeout(quoteShowFab, 180);
      });
      document.addEventListener('scroll', quoteHideFab, {passive: true, capture: true});

      function quoteWrap(ctx, text, maxW){
        var words = text.split(/\s+/), lines = [], line = '';
        words.forEach(function(w){
          var test = line ? (line + ' ' + w) : w;
          if(ctx.measureText(test).width > maxW && line){ lines.push(line); line = w; }
          else line = test;
        });
        if(line) lines.push(line);
        return lines;
      }
      function quoteOpenModal(text){
        var isUr = u;
        var m = document.createElement('div');
        m.className = 'quote-modal';
        m.setAttribute('role', 'dialog');
        m.setAttribute('aria-label', 'Share quote');
        m.innerHTML =
          '<div class="im-backdrop"></div>' +
          '<div class="im-card quote-card">' +
            '<button class="im-close" aria-label="Close">&times;</button>' +
            '<h3 class="serif">Share this quote</h3>' +
            '<p class="im-sub">A beautiful card, ready to share.</p>' +
            '<canvas id="quoteCanvas" width="1080" height="1080"></canvas>' +
            '<div class="quote-actions">' +
              '<button class="btn btn-sm" id="qDownload">Download PNG</button>' +
              '<button class="btn btn-sm btn-gold" id="qShare">Share</button>' +
              '<a class="btn btn-sm btn-ghost" id="qWa" target="_blank" rel="noopener">WhatsApp</a>' +
            '</div>' +
          '</div>';
        document.body.appendChild(m);
        document.body.style.overflow = 'hidden';
        requestAnimationFrame(function(){ requestAnimationFrame(function(){ m.classList.add('show'); }); });
        function close(){
          m.classList.remove('show');
          setTimeout(function(){ m.remove(); }, 350);
          document.body.style.overflow = '';
        }
        m.querySelector('.im-backdrop').addEventListener('click', close);
        m.querySelector('.im-close').addEventListener('click', close);

        var cv = m.querySelector('#quoteCanvas');
        var ctx = cv.getContext('2d');
        // background: deep oxblood gradient
        var g = ctx.createLinearGradient(0, 0, 1080, 1080);
        g.addColorStop(0, '#6E2A2A'); g.addColorStop(0.55, '#4A1C1C'); g.addColorStop(1, '#2A1210');
        ctx.fillStyle = g; ctx.fillRect(0, 0, 1080, 1080);
        // gold double border
        ctx.strokeStyle = '#B98A2F'; ctx.lineWidth = 6; ctx.strokeRect(48, 48, 984, 984);
        ctx.lineWidth = 2; ctx.strokeRect(72, 72, 936, 936);
        // corner ticks
        ctx.fillStyle = '#B98A2F';
        [[48,48],[1032,48],[48,1032],[1032,1032]].forEach(function(p){
          ctx.beginPath(); ctx.arc(p[0], p[1], 10, 0, Math.PI * 2); ctx.fill();
        });
        // quote mark
        ctx.fillStyle = 'rgba(185,138,47,.35)';
        ctx.font = '220px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.fillText('\u201C', 540, 300);
        // quote text
        var display = text.length > 300 ? text.slice(0, 297).trim() + '\u2026' : text;
        ctx.fillStyle = '#FFF6E3';
        ctx.direction = isUr ? 'rtl' : 'ltr';
        ctx.textAlign = 'center';
        ctx.font = isUr ? '54px "Noto Nastaliq Urdu", serif' : 'italic 52px Georgia, serif';
        var lines = quoteWrap(ctx, display, 880);
        var lineH = isUr ? 108 : 78;
        var maxLines = 9;
        if(lines.length > maxLines){
          lines = lines.slice(0, maxLines);
          lines[maxLines - 1] = lines[maxLines - 1].replace(/\s+\S*$/, '').trim() + '\u2026';
        }
        var startY = 540 - ((lines.length - 1) * lineH) / 2;
        lines.forEach(function(ln, i){ ctx.fillText(ln, 540, startY + i * lineH); });
        // divider
        ctx.strokeStyle = '#B98A2F'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(440, 830); ctx.lineTo(640, 830); ctx.stroke();
        // attribution
        ctx.direction = 'ltr';
        ctx.fillStyle = '#EADFC3';
        ctx.font = '600 34px Georgia, serif';
        ctx.fillText(n.title, 540, 890);
        ctx.fillStyle = '#B98A2F';
        ctx.font = '28px Georgia, serif';
        ctx.fillText('\u2014 AST Library', 540, 940);

        var pageUrl = 'https://ast-novels.vercel.app/novel.html?id=' + encodeURIComponent(slug);
        var shareText = '\u201C' + display + '\u201D \u2014 ' + n.title + ', via AST Library ' + pageUrl;
        m.querySelector('#qWa').href = 'https://wa.me/?text=' + encodeURIComponent(shareText);
        m.querySelector('#qDownload').addEventListener('click', function(){
          cv.toBlob(function(blob){
            if(!blob) return;
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'ast-novels-quote.png';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(function(){ URL.revokeObjectURL(a.href); }, 4000);
          }, 'image/png');
        });
        m.querySelector('#qShare').addEventListener('click', function(){
          cv.toBlob(function(blob){
            var done = false;
            if(blob && navigator.canShare){
              try{
                var file = new File([blob], 'ast-novels-quote.png', {type: 'image/png'});
                if(navigator.canShare({files: [file]})){
                  navigator.share({files: [file], title: n.title + ' — AST Library', text: shareText}).catch(function(){});
                  done = true;
                }
              }catch(e){}
            }
            if(!done){
              // fallback: WhatsApp with text
              window.open('https://wa.me/?text=' + encodeURIComponent(shareText), '_blank', 'noopener');
            }
          }, 'image/png');
        });
      }

      function markRead(i){
        var r = store.get('read', {}); r[slug] = r[slug] || [];
        if(r[slug].indexOf(i) === -1) r[slug].push(i);
        store.set('read', r);
      }
      function saveProgress(){
        var p = store.get('progress', {});
        p[slug] = { ch: ch, scroll: window.scrollY, at: Date.now() };
        store.set('progress', p);
      }

      function go(i){
        ttsStop();
        ch = Math.min(Math.max(i, 0), n.chapters.length - 1);
        render();
        window.scrollTo(0, 0);
        history.replaceState(null, '', 'read.html?id=' + encodeURIComponent(slug) + '&ch=' + ch);
      }

      /* Split chapter text into sentences; each becomes a highlightable span for read-aloud. */
      function splitSentences(text){
        var out = [], re = /[^.!?…۔؟]+[.!?…۔؟]+["'”’)\]]?|[^.!?…۔؟]+$/g, m;
        while((m = re.exec(text)) !== null){
          var s = m[0].trim();
          if(s) out.push(s);
        }
        return out.length ? out : [text];
      }
      function proseTTS(text){
        return String(text || '').split(/\n\s*\n/).map(function(p){
          var inner = splitSentences(p.trim()).map(function(s){
            return '<span class="tts-s">' + AN.esc(s) + '</span>';
          }).join(' ');
          return '<p>' + inner.replace(/\n/g, '<br>') + '</p>';
        }).join('');
      }

      function render(){
        var c = n.chapters[ch];
        document.title = (c.title || ('Chapter ' + (ch + 1))) + ' — ' + n.title + ' — AST Library';
        title.textContent = n.title;
        sel.value = String(ch);
        findClear();
        quoteHideFab();
        body.innerHTML =
          '<div class="ch-kicker">Chapter ' + (ch + 1) + ' of ' + n.chapters.length + '</div>' +
          '<h1 class="chapter-title' + (u ? ' urdu' : '') + '">' + AN.esc(c.title || ('Chapter ' + (ch + 1))) + '</h1>' +
          '<div class="ch-byline">' + AN.esc(n.title) + ' · by ' + AN.esc(n.author) + '</div>' +
          '<div class="prose' + (u ? ' urdu' : '') + '" data-uf="' + urdufont + '">' + proseTTS(c.text) + '</div>';
        var prev = n.chapters[ch - 1], next = n.chapters[ch + 1];
        nav.innerHTML =
          (prev ? '<a href="read.html?id=' + AN.esc(slug) + '&ch=' + (ch - 1) + '" data-nav="' + (ch - 1) + '"><span class="lbl">&larr; Previous</span><span class="t">' + AN.esc(prev.title || ('Chapter ' + ch)) + '</span></a>'
                : '<a class="disabled"><span class="lbl">&larr; Previous</span><span class="t">—</span></a>') +
          (next ? '<a class="next" href="read.html?id=' + AN.esc(slug) + '&ch=' + (ch + 1) + '" data-nav="' + (ch + 1) + '"><span class="lbl">Next &rarr;</span><span class="t">' + AN.esc(next.title || ('Chapter ' + (ch + 2))) + '</span></a>'
                : '<a class="next disabled"><span class="lbl">Next &rarr;</span><span class="t">—</span></a>');
        nav.querySelectorAll('[data-nav]').forEach(function(a){
          a.addEventListener('click', function(e){ e.preventDefault(); go(parseInt(a.getAttribute('data-nav'), 10)); });
        });
        paintTheme(); paintFont(); paintLH(); paintFab(); paintUrduFont();
        markRead(ch); saveProgress();
        /* bookshelves: starting a novel auto-shelves it as Currently Reading */
        if(window.ASTPlatform) window.ASTPlatform.autoShelfOnStart(slug);
        /* finished banner on the last chapter */
        (function(){
          var P = window.ASTPlatform;
          if(!P) return;
          var old = shell.querySelector('.finished-banner');
          if(old) old.remove();
          if(ch === n.chapters.length - 1 && P.getShelf(slug) !== 'finished'){
            var fb = document.createElement('div');
            fb.className = 'finished-banner';
            fb.innerHTML = '<span>Finished this book?</span>' +
              '<button type="button" class="btn btn-sm" id="fbDone">Mark as finished</button>';
            nav.parentNode.insertBefore(fb, nav);
            fb.querySelector('#fbDone').addEventListener('click', function(){
              P.setShelf(slug, 'finished');
              fb.innerHTML = '<span class="fb-done">&#10003; Shelved as Finished — well read!</span>';
            });
          }
        })();
      }

      /* reading progress bar + autosave scroll */
      var tick = null;
      window.addEventListener('scroll', function(){
        if(tick) return;
        tick = setTimeout(function(){
          tick = null;
          var h = document.documentElement;
          var max = h.scrollHeight - h.clientHeight;
          prog.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + '%';
          saveProgress();
        }, 120);
      }, {passive:true});

      /* restore scroll if arriving from novel page with saved position */
      var saved = store.get('progress', {})[slug];
      render();
      if(saved && saved.ch === ch && saved.scroll > 200){
        setTimeout(function(){ window.scrollTo(0, saved.scroll); }, 60);
      }
      /* platform: reading-time stats */
      if(window.ASTPlatform) window.ASTPlatform.trackReading(slug);
  }

  /* ================= PDF-mode reader (Drive-hosted PDFs via PDF.js) =================
     The PDF is fetched through the Google Drive API (file ID only, built at
     runtime) and rendered page-by-page inside the site. Readers never see
     the Drive URL and are never redirected. */
  function startPdfReader(n, pdfData){
    var root = document.getElementById('readerRoot');
    root.innerHTML = '<div class="empty-state"><div class="big">Opening…</div><p>Loading document pages.</p></div>';
    var slug = n.slug;
    var theme = store.get('reader_theme', 'day');
    var zoom = store.get('reader_pdfzoom', 1);

    loadPdfJs().then(function(pdfjs){
      return pdfjs.getDocument({ data: pdfData }).promise;
    }).then(function(pdf){
      var total = pdf.numPages;
      root.innerHTML = '';
      var shell = document.createElement('div');
      shell.className = 'reader pdf-mode';
      shell.setAttribute('data-theme', theme);
      shell.innerHTML =
        '<div class="progress-track" id="rProg"></div>' +
        '<div class="reader-bar"><div class="reader-bar-inner">' +
          '<a class="back" href="novel.html?id=' + AN.esc(n.slug) + '">&larr; <span>Novel</span></a>' +
          '<div class="r-title">' + AN.esc(n.title) + '</div>' +
          '<div class="reader-tools">' +
            '<button class="tool-btn" id="tMinus" aria-label="Smaller" title="Zoom out">A&minus;</button>' +
            '<button class="tool-btn" id="tPlus" aria-label="Larger" title="Zoom in">A+</button>' +
            '<button class="tool-btn" id="tDay" aria-label="Light theme" title="Light">&#9728;</button>' +
            '<button class="tool-btn" id="tSepia" aria-label="Sepia theme" title="Sepia">&#9696;</button>' +
            '<button class="tool-btn" id="tDark" aria-label="Dark theme" title="Dark">&#9790;</button>' +
            '<button class="tool-btn" id="tNight" aria-label="Night black theme" title="Night black">&#11035;</button>' +
            '<select class="tool-btn" id="pgSel" aria-label="Go to page"></select>' +
          '</div>' +
        '</div></div>' +
        '<div class="reader-body pdf-body" id="rBody"></div>' +
        '<div class="reader-nav" id="rNav">' +
          '<a id="pgPrev"><span class="lbl">&larr; Previous</span><span class="t" id="pgPrevT"></span></a>' +
          '<a class="next" id="pgNext"><span class="lbl">Next &rarr;</span><span class="t" id="pgNextT"></span></a>' +
        '</div>';
      root.appendChild(shell);
      document.body.classList.add('reader-page');
      installCopyProtection(shell.querySelector('#rBody'));

      var body = shell.querySelector('#rBody'),
          prog = shell.querySelector('#rProg'),
          sel = shell.querySelector('#pgSel'),
          pages = [], cur = 1;

      sel.innerHTML = Array.from({length: total}, function(_, i){
        return '<option value="' + (i + 1) + '">Page ' + (i + 1) + ' / ' + total + '</option>';
      }).join('');
      sel.addEventListener('change', function(){ goPage(parseInt(sel.value, 10)); });

      var THEMES = ['day', 'sepia', 'dark', 'night'];
      if(THEMES.indexOf(theme) === -1) theme = 'day';

      function paintTheme(){
        shell.setAttribute('data-theme', theme);
        [['tDay','day'],['tSepia','sepia'],['tDark','dark'],['tNight','night']].forEach(function(p){
          shell.querySelector('#' + p[0]).classList.toggle('on', theme === p[1]);
        });
      }
      shell.querySelector('#tDay').addEventListener('click', function(){ theme = 'day'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tSepia').addEventListener('click', function(){ theme = 'sepia'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tDark').addEventListener('click', function(){ theme = 'dark'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tNight').addEventListener('click', function(){ theme = 'night'; store.set('reader_theme', theme); paintTheme(); });
      shell.querySelector('#tMinus').addEventListener('click', function(){ zoom = Math.max(0.6, +(zoom - 0.15).toFixed(2)); store.set('reader_pdfzoom', zoom); renderAll(true); });
      shell.querySelector('#tPlus').addEventListener('click', function(){ zoom = Math.min(2.2, +(zoom + 0.15).toFixed(2)); store.set('reader_pdfzoom', zoom); renderAll(true); });

      function renderPage(num){
        var holder = pages[num - 1];
        if(!holder || holder.rendered) return Promise.resolve();
        holder.rendered = true;
        return pdf.getPage(num).then(function(page){
          var scale = 1.5 * zoom;
          var vp = page.getViewport({ scale: scale });
          var cv = document.createElement('canvas');
          cv.width = vp.width; cv.height = vp.height;
          cv.className = 'pdf-page';
          holder.el.innerHTML = '';
          holder.el.appendChild(cv);
          return page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        });
      }
      function renderAll(rerender){
        var jobs = [];
        for(var i = 1; i <= total; i++){
          var holder = pages[i - 1];
          if(rerender) holder.rendered = false;
          // render current + neighbors eagerly, rest lazily on scroll
          if(Math.abs(i - cur) <= 2) jobs.push(renderPage(i));
        }
        return Promise.all(jobs);
      }
      // build placeholders
      for(var i = 1; i <= total; i++){
        var d = document.createElement('div');
        d.className = 'pdf-holder';
        d.id = 'pdfp' + i;
        d.innerHTML = '<div class="pdf-loading">Page ' + i + '…</div>';
        body.appendChild(d);
        pages.push({ el: d, rendered: false });
      }
      // lazy render on scroll
      var io = 'IntersectionObserver' in window ? new IntersectionObserver(function(es){
        es.forEach(function(e){
          if(e.isIntersecting){
            var num = parseInt(e.target.id.replace('pdfp', ''), 10);
            renderPage(num);
            setCur(num, true);
          }
        });
      }, { rootMargin: '400px' }) : null;
      pages.forEach(function(p){ if(io) io.observe(p.el); });

      function setCur(num, fromScroll){
        cur = Math.min(Math.max(num, 1), total);
        sel.value = String(cur);
        shell.querySelector('#pgPrevT').textContent = cur > 1 ? 'Page ' + (cur - 1) : '—';
        shell.querySelector('#pgNextT').textContent = cur < total ? 'Page ' + (cur + 1) : '—';
        var pr = store.get('progress', {});
        pr[slug] = { ch: 0, pdfPage: cur, at: Date.now() };
        store.set('progress', pr);
        if(!fromScroll){
          var el = document.getElementById('pdfp' + cur);
          if(el) el.scrollIntoView();
        }
      }
      function goPage(num){
        setCur(num);
        renderPage(cur).then(function(){ renderPage(cur + 1); renderPage(cur - 1); });
      }
      shell.querySelector('#pgPrev').addEventListener('click', function(){ if(cur > 1) goPage(cur - 1); });
      shell.querySelector('#pgNext').addEventListener('click', function(){ if(cur < total) goPage(cur + 1); });

      /* progress bar */
      var tick = null;
      window.addEventListener('scroll', function(){
        if(tick) return;
        tick = setTimeout(function(){
          tick = null;
          var h = document.documentElement;
          var max = h.scrollHeight - h.clientHeight;
          prog.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + '%';
        }, 120);
      }, {passive:true});

      paintTheme();
      var saved = store.get('progress', {})[slug];
      var startPage = (saved && saved.pdfPage) || 1;
      document.title = n.title + ' — AST Library';
      setCur(startPage);
      renderAll(false);
      /* platform: reading-time stats */
      if(window.ASTPlatform) window.ASTPlatform.trackReading(slug);
    }).catch(function(){
      root.innerHTML = sourceErrorHTML(n);
    });
  }
})();
