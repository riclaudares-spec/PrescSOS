#!/usr/bin/env node
/**
 * PrescSOS v192 — Suíte de Testes Brutos e Criteriosos (Playwright / Chromium)
 * Bloqueia o deploy (exit code 1) se QUALQUER assert falhar em 360x800, 390x844 ou 1280x900.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');

const require = createRequire(import.meta.url);
let playwright;
const candidatePaths = [
  'playwright-core',
  'playwright',
  '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7fb2bbe8-f855-451f-b542-e466c4aeb403/scratch/v192/node_modules/playwright-core',
];
for (const p of candidatePaths) {
  try {
    playwright = require(p);
    if (playwright?.chromium) break;
  } catch {}
}
if (!playwright?.chromium) {
  console.error('ERRO FATAL: playwright-core não encontrado. Instale via npm i -D playwright-core.');
  process.exit(2);
}

const CHROME_PATH = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
const EXPECTED_PROXY = 'https://prescsos-ai-proxy.rikalaudares.workers.dev';
const VIEWPORTS = [
  { name: 'mobile-360', width: 360, height: 800 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'desktop-1280', width: 1280, height: 900 },
];

const REQUIRED_NEW_CARD_IDS = [
  'card-angioedema-hereditario-adult',
  'card-rabdomiolise-aguda-adult',
  'card-esteatose-hepatica-aguda-da-gestacao-ehag-adult',
  'card-acatisia-induzida-por-antipsicoticos-adult',
  'card-comportamento-suicida-autolesao-ped',
  'card-sindrome-da-pele-escaldada-estafilococica-ssss-ped',
  'card-onfalite-neonatal-ped',
  'card-enterocolite-necrosante-neonatal-ecn-ped',
];

const FUZZY_CASES = [
  { query: 'angioedem', expectedId: 'card-angioedema-hereditario-adult' },
  { query: 'rabdomioliz', expectedId: 'card-rabdomiolise-aguda-adult' },
  { query: 'onfalit', expectedId: 'card-onfalite-neonatal-ped' },
  { query: 'acatis', expectedId: 'card-acatisia-induzida-por-antipsicoticos-adult' },
];

const results = [];
let passCount = 0;
let failCount = 0;

function assertCheck(group, name, condition, detail = '') {
  const ok = Boolean(condition);
  if (ok) passCount++;
  else failCount++;
  results.push({ group, name, ok, detail });
  const icon = ok ? 'PASS' : 'FAIL';
  console.log(`[${icon}] [${group}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function startStaticServer(rootDir) {
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
    const filePath = path.join(rootDir, rel);
    if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function run() {
  const { server, url } = await startStaticServer(PUBLIC_DIR);
  const browser = await playwright.chromium.launch({
    executablePath: CHROME_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    // ------------------------------------------------------------------
    // [A] Standalone pages proxy & runtime check
    // ------------------------------------------------------------------
    for (const sp of ['pcr.html', 'fluxograma-pcr.html', 'apoio-diagnostico.html']) {
      const spCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const spPage = await spCtx.newPage();
      const spErrors = [];
      spPage.on('console', m => { if (m.type() === 'error') spErrors.push(m.text()); });
      spPage.on('pageerror', e => spErrors.push(e.message));
      await spPage.goto(`${url}/${sp}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await spPage.waitForTimeout(400);
      const spProxy = await spPage.evaluate(() => window.PRESCSOS_AI_PROXY_URL || '');
      assertCheck('A-Standalone', `${sp} PRESCSOS_AI_PROXY_URL`, spProxy === EXPECTED_PROXY, `got=${spProxy}`);
      assertCheck('A-Standalone', `${sp} zero runtime errors`, spErrors.length === 0, spErrors.join(' | '));
      await spCtx.close();
    }

    // ------------------------------------------------------------------
    // [A] + [B] + [C] Across all 3 Viewports
    // ------------------------------------------------------------------
    for (const vp of VIEWPORTS) {
      console.log(`\n==================== VIEWPORT: ${vp.name} (${vp.width}x${vp.height}) ====================`);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        permissions: ['clipboard-read', 'clipboard-write'],
      });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      page.on('console', msg => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', err => pageErrors.push(err.message));

      // Intercept clipboard writes so copyRx / copyAltBox can be asserted reliably headless
      await page.addInitScript(() => {
        window.__QA_LAST_CLIPBOARD = { plain: '', html: '', calls: 0 };
        const fakeClipboard = {
          write: async items => {
            window.__QA_LAST_CLIPBOARD.calls++;
            for (const item of items) {
              for (const t of item.types || []) {
                const blob = await item.getType(t);
                const text = await blob.text();
                if (t === 'text/plain') window.__QA_LAST_CLIPBOARD.plain = text;
                if (t === 'text/html') window.__QA_LAST_CLIPBOARD.html = text;
              }
            }
          },
          writeText: async txt => {
            window.__QA_LAST_CLIPBOARD.calls++;
            window.__QA_LAST_CLIPBOARD.plain = String(txt || '');
          },
        };
        try {
          Object.defineProperty(navigator, 'clipboard', {
            value: fakeClipboard,
            configurable: true,
          });
        } catch {}
      });

      await page.goto(`${url}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(700);

      // [A] Runtime & DOM integrity (run full checks in all viewports)
      const domA = await page.evaluate(reqIds => {
        const cards = Array.from(document.querySelectorAll('.rx-card'));
        const noId = cards.filter(c => !c.id).length;
        const idSet = new Set();
        const dupCardIds = [];
        for (const c of cards) {
          if (c.id) {
            if (idSet.has(c.id)) dupCardIds.push(c.id);
            idSet.add(c.id);
          }
        }
        const allIdCounts = {};
        document.querySelectorAll('[id]').forEach(el => {
          allIdCounts[el.id] = (allIdCounts[el.id] || 0) + 1;
        });
        const dupDomIds = Object.entries(allIdCounts).filter(([, v]) => v > 1).map(([k]) => k);
        const missingReq = reqIds.filter(id => !document.getElementById(id));
        const homeScrollW = document.documentElement.scrollWidth;
        const innerW = window.innerWidth;
        return {
          cardCount: cards.length,
          noId,
          dupCardIds,
          dupDomIds,
          proxyUrl: window.PRESCSOS_AI_PROXY_URL || '',
          missingReq,
          homeScrollW,
          innerW,
        };
      }, REQUIRED_NEW_CARD_IDS);

      assertCheck(`A-${vp.name}`, 'Total .rx-card === 692', domA.cardCount === 692, `found=${domA.cardCount}`);
      assertCheck(`A-${vp.name}`, '0 cards sem id', domA.noId === 0, `noId=${domA.noId}`);
      assertCheck(`A-${vp.name}`, '0 id duplicado em .rx-card', domA.dupCardIds.length === 0, domA.dupCardIds.join(', '));
      assertCheck(`A-${vp.name}`, '0 id duplicado no DOM inteiro', domA.dupDomIds.length === 0, domA.dupDomIds.slice(0, 8).join(', '));
      assertCheck(`A-${vp.name}`, 'window.PRESCSOS_AI_PROXY_URL correto', domA.proxyUrl === EXPECTED_PROXY, domA.proxyUrl);
      assertCheck(`A-${vp.name}`, 'Presença dos novos cards v192 (8/8 obrigatórios)', domA.missingReq.length === 0, domA.missingReq.join(', '));
      assertCheck(`B-${vp.name}`, 'Zero overflow horizontal na Home', domA.homeScrollW <= domA.innerW, `scrollW=${domA.homeScrollW} innerW=${domA.innerW}`);

      // [B] Full Layout Stress-Test (toggles, boxes, rx-drug, canonical order)
      const layoutB = await page.evaluate(() => {
        const rxRoute = document.querySelectorAll('.rx-route').length;
        const rxRef = document.querySelectorAll('.rx-ref').length;

        // Unhide main.app-shell + #ps-page-pcr panes temporarily in-memory (restored right after)
        // so getBoundingClientRect() measures REAL rendered geometry of all 675 cards & 2,010 toggles at this viewport width
        const main = document.querySelector('main.app-shell');
        const pcrPage = document.getElementById('ps-page-pcr');
        const paneAcls = document.getElementById('pane-acls');
        const panePals = document.getElementById('pane-pals');

        const prevMainStyle = main.getAttribute('style');
        const prevPcrStyle = pcrPage?.getAttribute('style');
        const prevAclsStyle = paneAcls?.getAttribute('style');
        const prevPalsStyle = panePals?.getAttribute('style');

        main.style.setProperty('display', 'block', 'important');
        if (pcrPage) {
          pcrPage.style.setProperty('display', 'block', 'important');
          pcrPage.style.setProperty('position', 'static', 'important');
        }
        if (paneAcls) paneAcls.style.setProperty('display', 'block', 'important');
        if (panePals) panePals.style.setProperty('display', 'block', 'important');

        const cards = Array.from(document.querySelectorAll('.rx-card'));
        const stdToggles = Array.from(document.querySelectorAll(
          '.rx-card > details.rx-signs, .rx-card > details.rx-discharge, .rx-card > details.rx-conduct, .rx-card > details.rx-wcalc, .rx-card > details.cf-drawer'
        ));
        const allowedLabels = new Set(['Sinais Clínicos', 'Pós-Alta', 'Conduta', 'Dose / Peso', 'Acompanhamento']);

        let openOnLoad = 0;
        const badHeight = [];
        const badMargin = [];
        const badGap = [];
        const truncatedTitles = [];
        const ellipsisTitles = [];
        const badLabels = [];

        for (const d of stdToggles) {
          if (d.open) openOnLoad++;
          const rect = d.getBoundingClientRect();
          if (rect.height < 46 || rect.height > 50) {
            badHeight.push(`${d.closest('.rx-card')?.id}:${d.className}=${rect.height.toFixed(1)}`);
          }
          const cs = getComputedStyle(d);
          const ml = parseFloat(cs.marginLeft);
          const mr = parseFloat(cs.marginRight);
          const mt = parseFloat(cs.marginTop);
          const mb = parseFloat(cs.marginBottom);
          if (Math.abs(ml - 12) > 1 || Math.abs(mr - 12) > 1) {
            badMargin.push(`${d.closest('.rx-card')?.id}:${ml}/${mr}`);
          }
          if (Math.abs(mt - 8) > 1 || Math.abs(mb - 8) > 1) {
            badGap.push(`${d.closest('.rx-card')?.id}:${mt}/${mb}`);
          }
          const summary = d.querySelector('summary');
          const titleSpan = summary?.querySelector('.rx-toggle-title, .cf-hdr-title') || summary;
          if (titleSpan) {
            const raw = titleSpan.textContent.replace(/\s+/g, ' ').trim();
            if (raw.includes('...') || raw.includes('…')) ellipsisTitles.push(`${d.closest('.rx-card')?.id}:${raw}`);
            if (!allowedLabels.has(raw)) badLabels.push(`${d.closest('.rx-card')?.id}:${raw}`);
            if (titleSpan.scrollWidth > titleSpan.clientWidth + 1) {
              truncatedTitles.push(`${d.closest('.rx-card')?.id}:${raw}(${titleSpan.scrollWidth}>${titleSpan.clientWidth})`);
            }
          }
        }

        // Inline style= inside .rx-card
        let inlineStyleCount = 0;
        for (const c of cards) {
          if (c.hasAttribute('style')) inlineStyleCount++;
          inlineStyleCount += c.querySelectorAll('[style]').length;
        }

        // .rx-alt-box checks
        const altBoxes = Array.from(document.querySelectorAll('.rx-card .rx-alt-box'));
        const badAltBoxes = [];
        for (const ab of altBoxes) {
          const cs = getComputedStyle(ab);
          const hasBtn = ab.querySelectorAll('button').length > 0;
          const okBg = cs.backgroundColor === 'rgb(255, 247, 237)';
          const okBorder = (cs.borderTopStyle === 'dashed' || cs.borderTopStyle === 'dotted') && cs.borderTopColor === 'rgb(234, 88, 12)';
          if (!hasBtn || !okBg || !okBorder) {
            badAltBoxes.push(`${ab.closest('.rx-card')?.id}(btn=${hasBtn},bg=${cs.backgroundColor},b=${cs.borderTopStyle}/${cs.borderTopColor})`);
          }
        }

        // .rx-drug checks (length <= 46, white-space nowrap, 1 line via getClientRects)
        const drugs = Array.from(document.querySelectorAll('.rx-card .rx-drug'));
        const longDrugs = [];
        const wrappedDrugs = [];
        const range = document.createRange();
        for (const d of drugs) {
          const txt = d.textContent.replace(/\s+/g, ' ').trim();
          if (txt.length > 46) longDrugs.push(`${d.closest('.rx-card')?.id}:${txt.length}:${txt}`);
          range.selectNodeContents(d);
          const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0);
          const linesY = [];
          for (const r of rects) {
            if (!linesY.some(y => Math.abs(y - r.top) < 4)) linesY.push(r.top);
          }
          if (d.getClientRects().length !== 1 || linesY.length > 1) {
            wrappedDrugs.push(`${d.closest('.rx-card')?.id}:${txt}(elRects=${d.getClientRects().length},lines=${linesY.length})`);
          }
        }

        // Posology CSS checks
        const posos = Array.from(document.querySelectorAll('.rx-card .rx-poso'));
        const badPoso = [];
        for (const p of posos.slice(0, 100)) {
          const cs = getComputedStyle(p);
          const fs = parseFloat(cs.fontSize);
          const lhRatio = parseFloat(cs.lineHeight) / fs;
          if (Math.abs(fs - 12) > 0.5 || Math.abs(lhRatio - 1.38) > 0.05 || cs.textAlign !== 'justify') {
            badPoso.push(`${p.closest('.rx-card')?.id}(fs=${fs},lh=${lhRatio.toFixed(2)},ta=${cs.textAlign})`);
          }
        }

        // Canonical child order across 100% of 675 cards
        const orderMap = {
          'rx-card-header': 0,
          'rx-signs': 1,
          'rx-body': 2,
          'rx-alt-box': 3,
          'rx-discharge': 4,
          'rx-conduct': 5,
          'rx-wcalc': 6,
          'cf-drawer': 7,
          'val-strip': 8,
        };
        const orderViolations = [];
        const cardOverflows = [];
        for (const c of cards) {
          const seq = [];
          for (const ch of c.children) {
            const cl = Array.from(ch.classList);
            const matched = Object.keys(orderMap).find(k => cl.includes(k));
            if (matched) seq.push([orderMap[matched], matched]);
          }
          const ranks = seq.map(x => x[0]);
          const sorted = [...ranks].sort((a, b) => a - b);
          if (ranks.some((v, i) => v !== sorted[i])) {
            orderViolations.push(`${c.id}:[${seq.map(x => x[1]).join('>')}]`);
          }
          if (c.scrollWidth > c.clientWidth + 1) {
            cardOverflows.push(`${c.id}(${c.scrollWidth}>${c.clientWidth})`);
          }
        }

        // Exhaustive .rx-line lateral alignment (.rx-qty ALWAYS on right side, never wrapped below .rx-drug)
        const wrappedQty = [];
        const lineOverflows = [];
        document.querySelectorAll('main.app-shell .rx-card .rx-line').forEach(line => {
          const cid = line.closest('.rx-card')?.id || '';
          const drug = line.querySelector('.rx-drug');
          const qty = line.querySelector('.rx-qty');
          if (drug && qty) {
            const dr = drug.getBoundingClientRect();
            const qr = qty.getBoundingClientRect();
            if (Math.abs(dr.top - qr.top) > 8) {
              wrappedQty.push(`${cid}:${drug.textContent.trim().slice(0,24)}`);
            }
          }
          if (line.scrollWidth > line.clientWidth + 2) {
            lineOverflows.push(`${cid}(${line.scrollWidth}>${line.clientWidth})`);
          }
        });

        // Exhaustive overflow check on ALL 180 .ex-card, 643 .alta-card, 38 .calc-card, 24 .aps-card, 22 .flx-card
        const otherOverflows = [];
        for (const sel of ['.ex-card', '.alta-card', '.calc-card', '.aps-card', '.flx-card']) {
          document.querySelectorAll('main.app-shell ' + sel).forEach(el => {
            if (el.scrollWidth > el.clientWidth + 2) {
              otherOverflows.push(`${sel}#${el.id}(${el.scrollWidth}>${el.clientWidth})`);
            }
          });
        }

        // Exhaustive audit of ALL inline handlers (onclick/onchange/oninput/onkeydown) for undefined global functions
        const missingHandlers = [];
        const fnRe = /\b([a-zA-Z_$][\w$]*)\s*\(/g;
        const jsBuiltins = new Set(['if','for','while','switch','return','typeof','Boolean','String','Number','Array','Math','Date','parseInt','parseFloat','encodeURIComponent','decodeURIComponent','setTimeout','clearTimeout','requestAnimationFrame','alert','confirm','console','event','window','document','this','close','open','focus','select','click','preventDefault','stopPropagation','querySelector','getElementById','closest','remove','add','toggle','trim','includes','toLowerCase','replace','scrollTo','scrollIntoView']);
        document.querySelectorAll('[onclick],[onchange],[oninput],[onkeydown]').forEach(el => {
          for (const attr of ['onclick','onchange','oninput','onkeydown']) {
            const val = el.getAttribute(attr);
            if (!val) continue;
            const stripped = val.replace(/\.\s*[a-zA-Z_$][\w$]*\s*\(/g, ' ');
            let m;
            while ((m = fnRe.exec(stripped)) !== null) {
              const fn = m[1];
              if (!jsBuiltins.has(fn) && typeof window[fn] !== 'function' && !missingHandlers.includes(fn)) {
                missingHandlers.push(fn);
              }
            }
          }
        });

        // 3. Ferramentas must have exactly 4 items (no duplicate Favoritos) with uniform height
        const toolEls = Array.from(document.querySelectorAll('#ps-home-screen .pmenu-grid > .pmenu-item'));
        const toolHeights = toolEls.map(el => Math.round(el.getBoundingClientRect().height));
        const hasDupFavInTools = toolEls.some(el => /favorit/i.test(el.textContent || ''));
        const uniformTools = toolHeights.length === 4 && !hasDupFavInTools && toolHeights.every(h => Math.abs(h - toolHeights[0]) <= 1);

        // .fav-top-btn absolute top position (above 1. Principais & hero grid) + pink gradient + white text
        const favBtn = document.querySelector('#ps-home-screen .fav-top-btn');
        const urgLbl = document.querySelector('#ps-home-screen .urg-lbl');
        const heroGrid = document.querySelector('#ps-home-screen .ps-home-hero-grid');
        let favTopCheck = { ok: false };
        if (favBtn && urgLbl && heroGrid) {
          const favR = favBtn.getBoundingClientRect();
          const urgR = urgLbl.getBoundingClientRect();
          const heroR = heroGrid.getBoundingClientRect();
          const cs = getComputedStyle(favBtn);
          const bgImg = cs.backgroundImage || '';
          favTopCheck = {
            ok: favR.height >= 40 && favR.top < urgR.top && favR.top < heroR.top &&
              bgImg.includes('236, 72, 153') && bgImg.includes('219, 39, 119') &&
              cs.color === 'rgb(255, 255, 255)',
            favTop: Math.round(favR.top),
            urgTop: Math.round(urgR.top),
            heroTop: Math.round(heroR.top),
            color: cs.color,
            bgImg: bgImg.slice(0, 80),
          };
        }

        // 5 toggles in 2. Pronto-Socorro & Calculadoras in exact order + 0 broken chip anchors
        const p2Toggles = Array.from(document.querySelectorAll('#ps-home-screen details.pmenu-toggle'));
        const p2Order = p2Toggles.map(d => {
          const lbl = d.querySelector('summary > span:first-child')?.textContent?.trim() || '';
          const cnt = d.querySelectorAll('a.pmenu-chip').length;
          const broken = Array.from(d.querySelectorAll('a.pmenu-chip[href^="#"]')).filter(a => !document.getElementById(a.getAttribute('href').slice(1))).length;
          return { lbl, cnt, broken, open: d.open };
        });
        const expectedOrder = [
          ['Adulto', 20],
          ['Pediatria', 14],
          ['Gestantes', 23],
          ['Saúde da Mulher', 25],
          ['Calculadoras', 8],
        ];
        const p2OrderOk = p2Order.length === 5 && expectedOrder.every(([l, c], i) =>
          p2Order[i].lbl === l && p2Order[i].cnt === c && p2Order[i].broken === 0 && !p2Order[i].open
        );

        // Restore original visibility
        if (prevMainStyle === null) main.removeAttribute('style'); else main.setAttribute('style', prevMainStyle);
        if (pcrPage) { if (prevPcrStyle === null) pcrPage.removeAttribute('style'); else pcrPage.setAttribute('style', prevPcrStyle); }
        if (paneAcls) { if (prevAclsStyle === null) paneAcls.removeAttribute('style'); else paneAcls.setAttribute('style', prevAclsStyle); }
        if (panePals) { if (prevPalsStyle === null) panePals.removeAttribute('style'); else panePals.setAttribute('style', prevPalsStyle); }

        return {
          rxRoute,
          rxRef,
          stdToggleCount: stdToggles.length,
          openOnLoad,
          badHeightCount: badHeight.length,
          badHeightSample: badHeight.slice(0, 5),
          badMarginCount: badMargin.length,
          badGapCount: badGap.length,
          truncatedCount: truncatedTitles.length,
          truncatedSample: truncatedTitles.slice(0, 5),
          ellipsisCount: ellipsisTitles.length,
          badLabelsCount: badLabels.length,
          inlineStyleCount,
          altBoxCount: altBoxes.length,
          badAltBoxesCount: badAltBoxes.length,
          badAltSample: badAltBoxes.slice(0, 5),
          drugCount: drugs.length,
          longDrugsCount: longDrugs.length,
          wrappedDrugsCount: wrappedDrugs.length,
          wrappedDrugsSample: wrappedDrugs.slice(0, 5),
          badPosoCount: badPoso.length,
          orderViolationsCount: orderViolations.length,
          orderViolationsSample: orderViolations.slice(0, 5),
          cardOverflowsCount: cardOverflows.length,
          cardOverflowsSample: cardOverflows.slice(0, 5),
          wrappedQtyCount: wrappedQty.length,
          wrappedQtySample: wrappedQty.slice(0, 5),
          lineOverflowsCount: lineOverflows.length,
          lineOverflowsSample: lineOverflows.slice(0, 5),
          otherOverflowsCount: otherOverflows.length,
          otherOverflowsSample: otherOverflows.slice(0, 6),
          missingHandlers,
          uniformTools,
          toolHeights,
          hasDupFavInTools,
          favTopCheck,
          p2OrderOk,
          p2Order,
        };
      });

      assertCheck(`B-${vp.name}`, '0 .rx-route no DOM', layoutB.rxRoute === 0, `found=${layoutB.rxRoute}`);
      assertCheck(`B-${vp.name}`, '0 .rx-ref no DOM', layoutB.rxRef === 0, `found=${layoutB.rxRef}`);
      assertCheck(`B-${vp.name}`, '0 style= inline dentro de .rx-card', layoutB.inlineStyleCount === 0, `found=${layoutB.inlineStyleCount}`);
      assertCheck(`B-${vp.name}`, 'Total toggles padrão === 2.061', layoutB.stdToggleCount === 2061, `found=${layoutB.stdToggleCount}`);
      assertCheck(`B-${vp.name}`, '100% dos 2.061 toggles fechados no load', layoutB.openOnLoad === 0, `open=${layoutB.openOnLoad}`);
      assertCheck(`B-${vp.name}`, 'Altura de todos os 2.061 toggles entre 46px–50px', layoutB.badHeightCount === 0, layoutB.badHeightSample.join(' | '));
      assertCheck(`B-${vp.name}`, 'Margem lateral 12px e gap vertical 8px nos toggles', layoutB.badMarginCount === 0 && layoutB.badGapCount === 0, `m=${layoutB.badMarginCount} g=${layoutB.badGapCount}`);
      assertCheck(`B-${vp.name}`, '0 truncamento, 0 reticências e rótulos canônicos nos toggles', layoutB.truncatedCount === 0 && layoutB.ellipsisCount === 0 && layoutB.badLabelsCount === 0, `trunc=${layoutB.truncatedCount} ell=${layoutB.ellipsisCount} lbl=${layoutB.badLabelsCount}`);
      assertCheck(`B-${vp.name}`, `Todas ${layoutB.altBoxCount} .rx-alt-box padronizadas (#FFF7ED + #EA580C + botão)`, layoutB.badAltBoxesCount === 0, layoutB.badAltSample.join(' | '));
      assertCheck(`B-${vp.name}`, `Todos ${layoutB.drugCount} .rx-drug <= 46 chars e em 1 linha`, layoutB.longDrugsCount === 0 && layoutB.wrappedDrugsCount === 0, `long=${layoutB.longDrugsCount} wrap=${layoutB.wrappedDrugsCount} ${layoutB.wrappedDrugsSample.join(' | ')}`);
      assertCheck(`B-${vp.name}`, `Todos ${layoutB.drugCount} .rx-qty alinhados na lateral direita (0 quebrando abaixo) e 0 overflow em .rx-line`, layoutB.wrappedQtyCount === 0 && layoutB.lineOverflowsCount === 0, `wrapQty=${layoutB.wrappedQtyCount} lineOv=${layoutB.lineOverflowsCount} ${layoutB.wrappedQtySample.concat(layoutB.lineOverflowsSample).join(' | ')}`);
      assertCheck(`B-${vp.name}`, 'Posologias 12px / line-height 1.38 / justify', layoutB.badPosoCount === 0, `bad=${layoutB.badPosoCount}`);
      assertCheck(`B-${vp.name}`, 'Ordem canônica de filhos em 100% dos 692 cards', layoutB.orderViolationsCount === 0, layoutB.orderViolationsSample.join(' | '));
      assertCheck(`B-${vp.name}`, '0 cards com overflow horizontal (692 rx-card + 180 ex + 643 alta + 38 calc + 24 aps + 22 flx)', layoutB.cardOverflowsCount === 0 && layoutB.otherOverflowsCount === 0, layoutB.cardOverflowsSample.concat(layoutB.otherOverflowsSample).join(' | '));
      assertCheck(`B-${vp.name}`, '0 handlers inline (onclick/oninput/onchange) apontando p/ função inexistente', layoutB.missingHandlers.length === 0, layoutB.missingHandlers.join(', '));
      assertCheck(`B-${vp.name}`, '3. Ferramentas sem Favoritos duplicado (4 itens uniformes)', layoutB.uniformTools, JSON.stringify({ heights: layoutB.toolHeights, dupFav: layoutB.hasDupFavInTools }));
      assertCheck(`B-${vp.name}`, 'Botão ♥ Favoritos (.fav-top-btn) rosa no topo absoluto acima de 1. Principais e Hero Grid', layoutB.favTopCheck.ok, JSON.stringify(layoutB.favTopCheck));
      assertCheck(`B-${vp.name}`, '5 toggles na ordem Adulto(20)→Pediatria(14)→Gestantes(23)→Saúde da Mulher(25)→Calculadoras(8) com 0 links quebrados', layoutB.p2OrderOk, JSON.stringify(layoutB.p2Order));

      // [B-Interactive] Click open/close toggles on 30 cards (15 old + 15 new) in mobile-390
      if (vp.name === 'mobile-390') {
        const sampleIds = await page.evaluate(reqNew => {
          const allIds = Array.from(document.querySelectorAll('main.app-shell .rx-card[id]')).map(c => c.id);
          const old15 = allIds.filter(id => !reqNew.includes(id)).slice(0, 15);
          const new15 = [...reqNew, ...allIds.slice(-15)].filter((v, i, a) => a.indexOf(v) === i).slice(0, 15);
          return [...old15, ...new15];
        }, REQUIRED_NEW_CARD_IDS);

        let clickedOk = 0;
        let modalOverflowCards = 0;
        for (const cid of sampleIds) {
          await page.evaluate(id => window.openMenuModal(id), cid);
          await page.waitForTimeout(30);
          const isVisible = await page.evaluate(() => {
            const modal = document.getElementById('ps-subpage-modal');
            return modal && getComputedStyle(modal).display !== 'none';
          });
          if (!isVisible) continue;
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          if (overflow) modalOverflowCards++;
          const firstSum = page.locator('#ps-modal-body details.rx-toggle-box > summary').first();
          const before = await page.evaluate(() => document.querySelector('#ps-modal-body details.rx-toggle-box')?.open);
          await firstSum.click();
          const afterOpen = await page.evaluate(() => document.querySelector('#ps-modal-body details.rx-toggle-box')?.open);
          await firstSum.click();
          const afterClose = await page.evaluate(() => document.querySelector('#ps-modal-body details.rx-toggle-box')?.open);
          if (before === false && afterOpen === true && afterClose === false) clickedOk++;
        }
        await page.evaluate(() => window.closeSubpageModal && window.closeSubpageModal());
        await page.waitForTimeout(80);
        assertCheck(`B-${vp.name}`, 'Abrir/fechar toggle via clique em 30 cards (15 antigos + 15 novos)', clickedOk === 30, `ok=${clickedOk}/30`);
        assertCheck(`B-${vp.name}`, 'Zero overflow horizontal nos 30 cards abertos no modal', modalOverflowCards === 0, `overflow=${modalOverflowCards}`);
      }

      // [C] Critical Functional Tests
      // C1: Menu 1. Principais order
      const menuCheck = await page.evaluate(() => {
        const home = document.getElementById('ps-home-screen');
        if (!home) return { ok: false, reason: 'no #ps-home-screen' };
        const topItems = Array.from(home.querySelectorAll('.ps-home-hero-grid a, .ps-home-hero-grid button')).map(e => e.innerText.replace(/\s+/g, ' ').trim());
        const linearItems = Array.from(home.querySelectorAll(':scope > a.pmenu-top-cta')).map(e => e.innerText.replace(/\s+/g, ' ').trim());
        const hasPrescIA = topItems.length === 3 && /PrescIA/i.test(topItems[0]);
        const hasEcg = topItems.length === 3 && /ECG-IA/i.test(topItems[1]);
        const hasPcr = topItems.length === 3 && /PCR/i.test(topItems[2]);
        const linearOrderOk = linearItems.length === 3 &&
          /SRI\s*\/\s*IOT/i.test(linearItems[0]) &&
          /Calculadoras/i.test(linearItems[1]) &&
          /Carteira de Vacina/i.test(linearItems[2]);
        return {
          ok: hasPrescIA && hasEcg && hasPcr && linearOrderOk,
          topItems,
          linearItems,
        };
      });
      assertCheck(`C-${vp.name}`, 'Menu 1. Principais: grade (PrescIA, ECG-IA, PCR) + ordem SRI/IOT → Calculadoras → Carteira de Vacinação', menuCheck.ok, JSON.stringify({ top: menuCheck.topItems, linear: menuCheck.linearItems }));

      // C2: Fuzzy search (run in mobile-390 and desktop-1280)
      if (vp.name !== 'mobile-360') {
        for (const fc of FUZZY_CASES) {
          await page.fill('#quick-filter', fc.query);
          await page.waitForTimeout(200);
          const fuzzyRes = await page.evaluate(({ q, expectedId }) => {
            const res = window.psSmartSearch && typeof window.psSmartSearch.search === 'function'
              ? window.psSmartSearch.search(q)
              : null;
            const list = Array.isArray(res?.results) ? res.results : [];
            const hitIds = list.flatMap(r => (r.cond?.rxList || []).map(x => x.id));
            const overlay = document.getElementById('ps-smart-search-overlay');
            const overlayOpen = !!overlay?.classList.contains('open');
            const overlayHasId = (overlay?.innerHTML || '').includes(expectedId);
            return { matched: hitIds.includes(expectedId) && overlayOpen && overlayHasId, overlayOpen, top3: hitIds.slice(0, 3) };
          }, { q: fc.query, expectedId: fc.expectedId });
          assertCheck(`C-${vp.name}`, `Busca fuzzy "${fc.query}" retorna ${fc.expectedId}`, fuzzyRes.matched, `open=${fuzzyRes.overlayOpen} top3=${JSON.stringify(fuzzyRes.top3)}`);
        }
        await page.fill('#quick-filter', '');
        await page.evaluate(() => window.psSmartSearch?.close && window.psSmartSearch.close());
      }

      // C3: Rich HTML Copy — copyRx() and copyAltBox()
      if (vp.name === 'mobile-390') {
        await page.evaluate(() => window.openMenuModal('card-angioedema-hereditario-adult'));
        await page.waitForTimeout(100);
        const rxCopy = await page.evaluate(async () => {
          window.__QA_LAST_CLIPBOARD = { plain: '', html: '', calls: 0 };
          const btn = document.querySelector('#ps-modal-body .rx-card-header button.copy-btn');
          if (!btn) return { ok: false, reason: 'no copy-btn' };
          window.copyRx(btn);
          await new Promise(r => setTimeout(r, 80));
          return { ...window.__QA_LAST_CLIPBOARD };
        });
        const rxPlainOk = /^USO\s+/i.test(rxCopy.plain) && rxCopy.plain.includes('\n') && !/Copiar|Alta|Exames/i.test(rxCopy.plain);
        const rxHtmlOk = rxCopy.html.includes('<div') && !/Copiar Alternativa|📋/i.test(rxCopy.html);
        assertCheck(`C-${vp.name}`, 'copyRx() Rich HTML inicia em USO ..., preserva quebras e exclui botões', rxPlainOk && rxHtmlOk, `plainStart=${JSON.stringify(rxCopy.plain.slice(0, 40))} htmlLen=${rxCopy.html.length}`);

        const altCopy = await page.evaluate(async () => {
          window.__QA_LAST_CLIPBOARD = { plain: '', html: '', calls: 0 };
          const btn = document.querySelector('#ps-modal-body .rx-alt-box button[onclick*="copyAltBox"]');
          if (!btn) return { ok: false, reason: 'no copyAltBox btn' };
          window.copyAltBox(btn);
          await new Promise(r => setTimeout(r, 80));
          return { ...window.__QA_LAST_CLIPBOARD };
        });
        const altPlainOk = /^USO\s+/i.test(altCopy.plain) && altCopy.plain.includes('\n') && !/Copiar Alternativa|📋/i.test(altCopy.plain);
        const altHtmlOk = altCopy.html.includes('<div') && !/Copiar Alternativa|📋/i.test(altCopy.html);
        assertCheck(`C-${vp.name}`, 'copyAltBox() Rich HTML inicia em USO ..., preserva quebras e exclui botões', altPlainOk && altHtmlOk, `plainStart=${JSON.stringify(altCopy.plain.slice(0, 40))} htmlLen=${altCopy.html.length}`);

        await page.evaluate(() => window.closeSubpageModal && window.closeSubpageModal());
        await page.waitForTimeout(80);

        // C4: Carteira de Vacinação PNI/MS 2026 (4 profiles, toggling vaccines, PNG generation)
        await page.evaluate(() => window.openMenuModal('sec-carteira-vacinacao-fluxo'));
        await page.waitForTimeout(200);
        const vaxResult = await page.evaluate(async () => {
          const modal = document.getElementById('ps-modal-body');
          const tabBtns = Array.from(modal.querySelectorAll('.vax-tab'));
          const profilesTested = [];
          for (const tb of tabBtns) {
            tb.click();
            profilesTested.push(tb.textContent.trim());
          }
          // Return to ped tab and toggle first 3 vaccine chips (verifying 3-state cycle)
          if (tabBtns[0]) tabBtns[0].click();
          const chips = Array.from(modal.querySelectorAll('.vax-chip'));
          let toggled = 0;
          for (let i = 0; i < Math.min(3, chips.length); i++) {
            const chip = modal.querySelectorAll('.vax-chip')[i];
            const s0 = chip.className + '|' + chip.textContent;
            chip.click();
            const chipAfter1 = modal.querySelectorAll('.vax-chip')[i];
            const s1 = chipAfter1.className + '|' + chipAfter1.textContent;
            chipAfter1.click();
            const chipAfter2 = modal.querySelectorAll('.vax-chip')[i];
            const s2 = chipAfter2.className + '|' + chipAfter2.textContent;
            if (s0 !== s1 && s1 !== s2) toggled++;
          }
          // Test PNG canvas generation via psVaxBuildCanvas()
          let pngOk = false;
          let pngBytes = 0;
          if (typeof window.psVaxBuildCanvas === 'function') {
            const canvas = await window.psVaxBuildCanvas();
            if (canvas && typeof canvas.toDataURL === 'function') {
              const dataUrl = canvas.toDataURL('image/png');
              pngOk = dataUrl.startsWith('data:image/png;base64,') && dataUrl.length > 5000;
              pngBytes = dataUrl.length;
            }
          }
          return { profilesCount: profilesTested.length, profilesTested, vaxChipsCount: chips.length, toggled, pngOk, pngBytes };
        });
        assertCheck(`C-${vp.name}`, 'Carteira de Vacinação: alternar 4 perfis', vaxResult.profilesCount === 4, `profiles=${vaxResult.profilesCount} (${vaxResult.profilesTested.join(', ')})`);
        assertCheck(`C-${vp.name}`, 'Carteira de Vacinação: marcar/alternar vacinas (ciclo 3 estados)', vaxResult.toggled === 3, `toggled=${vaxResult.toggled}/3`);
        assertCheck(`C-${vp.name}`, 'Carteira de Vacinação: geração de imagem PNG sem erro', vaxResult.pngOk, `pngBytes=${vaxResult.pngBytes}`);

        await page.evaluate(() => window.closeSubpageModal && window.closeSubpageModal());
        await page.waitForTimeout(80);

        // C5: PrescIA & ECG-IA status "IA Ativa (Pronta)" + Worker endpoint + Gemini 3.8 Flash + round-trip Chave Própria ↔ IA Pronta
        await page.evaluate(() => window.openPrescPage('apoio-diagnostico'));
        await page.waitForTimeout(200);
        const prescIaCheck = await page.evaluate(() => {
          const badge = document.getElementById('hma-mode-text')?.textContent?.trim() || '';
          const cfgBtn = document.getElementById('hma-cfg-toggle')?.textContent?.trim() || '';
          const modalHasHma = !!document.querySelector('#ps-modal-body #hma-triagem-sec, #ps-page-apoio.active #hma-triagem-sec');
          const drawerIntro = document.querySelector('#hma-cfg-drawer .hma-cfg-intro')?.textContent || '';
          const has38 = /Gemini 3\.8 Flash/i.test(drawerIntro);
          // Test saving a custom key via real UI input + hmaSaveConfig() and returning to IA Pronta via hmaClearKey()
          const keyInp = document.getElementById('hma-api-key');
          if (keyInp) keyInp.value = 'TEST_QA_CUSTOM_KEY_1234567890';
          if (typeof window.hmaSaveConfig === 'function') window.hmaSaveConfig();
          const badgeCustom = document.getElementById('hma-mode-text')?.textContent?.trim() || '';
          if (typeof window.hmaClearKey === 'function') window.hmaClearKey();
          const badgeRestored = document.getElementById('hma-mode-text')?.textContent?.trim() || '';
          return { badge, cfgBtn, modalHasHma, has38, badgeCustom, badgeRestored, proxy: window.PRESCSOS_AI_PROXY_URL };
        });
        assertCheck(`C-${vp.name}`, 'PrescIA: "IA Ativa (Pronta)", Worker ativo, Gemini 3.8 Flash e ciclo Chave Própria ↔ IA Pronta',
          prescIaCheck.modalHasHma && /IA Ativa \(Pronta\)/i.test(prescIaCheck.badge) && prescIaCheck.has38 &&
          /Chave Própria/i.test(prescIaCheck.badgeCustom) && /IA Ativa \(Pronta\)/i.test(prescIaCheck.badgeRestored) &&
          prescIaCheck.proxy === EXPECTED_PROXY,
          JSON.stringify(prescIaCheck));
        await page.evaluate(() => window.closePrescPage && window.closePrescPage());
        await page.waitForTimeout(80);

        await page.evaluate(() => window.openMenuModal('ecg-ia-sec'));
        await page.waitForTimeout(200);
        const ecgIaCheck = await page.evaluate(() => {
          const badge = document.getElementById('ecg-mode-text')?.textContent?.trim() || '';
          const cfgBtn = document.getElementById('ecg-cfg-toggle')?.textContent?.trim() || '';
          const modalHasEcg = !!document.querySelector('#ps-modal-body #ecg-ia-sec');
          return { badge, cfgBtn, modalHasEcg, proxy: window.PRESCSOS_AI_PROXY_URL };
        });
        assertCheck(`C-${vp.name}`, 'ECG-IA abre corretamente com status "IA Ativa (Pronta)" e Worker ativo', ecgIaCheck.modalHasEcg && /IA Ativa \(Pronta\)/i.test(ecgIaCheck.badge) && ecgIaCheck.proxy === EXPECTED_PROXY, JSON.stringify(ecgIaCheck));
        await page.evaluate(() => window.closeSubpageModal && window.closeSubpageModal());
        await page.waitForTimeout(80);

        // C6: Broken internal # links (excluding #page=...)
        const brokenLinks = await page.evaluate(() => {
          const broken = [];
          document.querySelectorAll('a[href^="#"]').forEach(a => {
            const href = a.getAttribute('href');
            if (!href || href === '#' || href.startsWith('#page=')) return;
            const id = decodeURIComponent(href.slice(1));
            if (!document.getElementById(id)) broken.push(href);
          });
          return broken;
        });
        assertCheck(`C-${vp.name}`, '0 links internos # quebrados (excluindo #page=...)', brokenLinks.length === 0, brokenLinks.slice(0, 10).join(', '));

        // C7: Smart search keeps top menu (#interactive-toolbar) sharp, unblurred, above backdrop and directly editable
        await page.fill('#quick-filter', 'angioedem');
        await page.waitForTimeout(220);
        const topbarSearchCheck = await page.evaluate(() => {
          const tb = document.getElementById('interactive-toolbar');
          const qf = document.getElementById('quick-filter');
          const bd = document.getElementById('ps-smart-search-backdrop');
          const ov = document.getElementById('ps-smart-search-overlay');
          if (!tb || !qf || !bd || !ov) return { ok: false, reason: 'missing elements' };
          const tbRect = tb.getBoundingClientRect();
          const qfRect = qf.getBoundingClientRect();
          const bdRect = bd.getBoundingClientRect();
          const tbCs = getComputedStyle(tb);
          const bdCs = getComputedStyle(bd);
          const hitEl = document.elementFromPoint(qfRect.left + qfRect.width / 2, qfRect.top + qfRect.height / 2);
          return {
            bodyHasClass: document.body.classList.contains('ps-ss-open'),
            ovOpen: ov.classList.contains('open'),
            tbZ: parseInt(tbCs.zIndex, 10),
            bdZ: parseInt(bdCs.zIndex, 10),
            tbFilter: tbCs.filter,
            bdTop: Math.round(bdRect.top),
            tbBottom: Math.round(tbRect.bottom),
            hitIsInput: hitEl === qf,
          };
        });
        // Click directly on #quick-filter while overlay is open and edit query to verify it stays editable
        await page.click('#quick-filter');
        await page.fill('#quick-filter', 'rabdomioliz');
        await page.waitForTimeout(200);
        const editedQueryOk = await page.evaluate(() => {
          const ov = document.getElementById('ps-smart-search-overlay');
          return !!ov?.classList.contains('open') && (ov.innerHTML || '').includes('card-rabdomiolise-aguda-adult');
        });
        await page.fill('#quick-filter', '');
        await page.evaluate(() => window.psSmartSearch?.close && window.psSmartSearch.close());
        const c7Ok = topbarSearchCheck.bodyHasClass &&
          topbarSearchCheck.ovOpen &&
          topbarSearchCheck.tbZ > topbarSearchCheck.bdZ &&
          topbarSearchCheck.tbFilter === 'none' &&
          topbarSearchCheck.bdTop >= topbarSearchCheck.tbBottom - 2 &&
          topbarSearchCheck.hitIsInput &&
          editedQueryOk;
        assertCheck(`C-${vp.name}`, 'Busca inteligente mantém menu superior nítido (sem blur), acima do backdrop e editável', c7Ok, JSON.stringify({ ...topbarSearchCheck, editedQueryOk }));

        // C8A: Mobile system back gesture (History API / popstate via page.goBack)
        await page.evaluate(() => window.openInSubpageModal('card-angioedema-hereditario-adult', false));
        await page.waitForTimeout(100);
        await page.evaluate(() => window.openInSubpageModal('card-rabdomiolise-aguda-adult', true));
        await page.waitForTimeout(100);
        const stateAtB = await page.evaluate(() => ({
          hasB: !!document.querySelector('#ps-modal-body #card-rabdomiolise-aguda-adult'),
          backTxt: document.getElementById('ps-modal-back-btn')?.textContent?.trim(),
        }));
        await page.goBack();
        await page.waitForTimeout(180);
        const stateAfterBack1 = await page.evaluate(() => ({
          modalOpen: getComputedStyle(document.getElementById('ps-subpage-modal')).display !== 'none',
          hasA: !!document.querySelector('#ps-modal-body #card-angioedema-hereditario-adult'),
          backTxt: document.getElementById('ps-modal-back-btn')?.textContent?.trim(),
        }));
        await page.goBack();
        await page.waitForTimeout(180);
        const stateAfterBack2 = await page.evaluate(() => ({
          modalOpen: getComputedStyle(document.getElementById('ps-subpage-modal')).display !== 'none',
        }));
        const c8aOk = stateAtB.hasB && stateAtB.backTxt === '← Voltar' &&
          stateAfterBack1.modalOpen && stateAfterBack1.hasA && stateAfterBack1.backTxt === '← Início' &&
          !stateAfterBack2.modalOpen;
        assertCheck(`C-${vp.name}`, 'Gesto Voltar do sistema (History API / popstate) volta B → A → Início', c8aOk, JSON.stringify({ stateAtB, stateAfterBack1, stateAfterBack2 }));

        // C8B: Direct touch swipe left-to-right on screen (returns B → A → Início; vertical scroll does NOT trigger back)
        await page.evaluate(() => window.openInSubpageModal('card-angioedema-hereditario-adult', false));
        await page.waitForTimeout(80);
        await page.evaluate(() => window.openInSubpageModal('card-rabdomiolise-aguda-adult', true));
        await page.waitForTimeout(80);

        // Helper to dispatch realistic TouchEvent swipe sequence
        const dispatchSwipe = async (x0, y0, x1, y1) => {
          await page.evaluate(({ x0, y0, x1, y1 }) => {
            const target = document.getElementById('ps-modal-body') || document.body;
            const makeEv = (type, x, y, includeTouch) => {
              const ev = new Event(type, { bubbles: true, cancelable: true });
              const pt = { clientX: x, clientY: y, identifier: 1, target };
              Object.defineProperty(ev, 'touches', { value: includeTouch ? [pt] : [] });
              Object.defineProperty(ev, 'changedTouches', { value: [pt] });
              return ev;
            };
            target.dispatchEvent(makeEv('touchstart', x0, y0, true));
            target.dispatchEvent(makeEv('touchmove', (x0 + x1) / 2, (y0 + y1) / 2, true));
            target.dispatchEvent(makeEv('touchmove', x1, y1, true));
            target.dispatchEvent(makeEv('touchend', x1, y1, false));
          }, { x0, y0, x1, y1 });
          await page.waitForTimeout(280);
        };

        // Vertical scroll must NOT trigger back
        await dispatchSwipe(190, 520, 200, 240);
        const stillAtBAfterScroll = await page.evaluate(() => !!document.querySelector('#ps-modal-body #card-rabdomiolise-aguda-adult'));
        // Horizontal swipe right: B → A
        await dispatchSwipe(24, 340, 150, 348);
        const backToAOnSwipe = await page.evaluate(() => ({
          modalOpen: getComputedStyle(document.getElementById('ps-subpage-modal')).display !== 'none',
          hasA: !!document.querySelector('#ps-modal-body #card-angioedema-hereditario-adult'),
        }));
        // Horizontal swipe right again: A → Home
        await dispatchSwipe(24, 340, 150, 346);
        const backToHomeOnSwipe = await page.evaluate(() => ({
          modalOpen: getComputedStyle(document.getElementById('ps-subpage-modal')).display !== 'none',
        }));
        const c8bOk = stillAtBAfterScroll && backToAOnSwipe.modalOpen && backToAOnSwipe.hasA && !backToHomeOnSwipe.modalOpen;
        assertCheck(`C-${vp.name}`, 'Deslizar dedo da esquerda p/ direita na tela volta B → A → Início (sem disparar em rolagem vertical)', c8bOk, JSON.stringify({ stillAtBAfterScroll, backToAOnSwipe, backToHomeOnSwipe }));

        // C9: Toggles Gestantes (23) e Saúde da Mulher (24) no Menu e na Página Inicial (rosa, 0 âncoras quebradas)
        const gestMulherCheck = await page.evaluate(() => {
          const hGest = document.querySelector('#ps-home-screen details.pmenu-toggle.gest-tgl');
          const mGest = document.querySelector('#prescsos-menu-drawer details.pmenu-toggle.gest-tgl');
          const hMul = document.querySelector('#ps-home-screen details.pmenu-toggle.mulher-tgl');
          const mMul = document.querySelector('#prescsos-menu-drawer details.pmenu-toggle.mulher-tgl');
          if (!hGest || !mGest || !hMul || !mMul) return { ok: false, reason: 'missing gest/mulher toggles' };
          const hGestChips = Array.from(hGest.querySelectorAll('a.pmenu-chip'));
          const mGestChips = Array.from(mGest.querySelectorAll('a.pmenu-chip'));
          const hMulChips = Array.from(hMul.querySelectorAll('a.pmenu-chip'));
          const mMulChips = Array.from(mMul.querySelectorAll('a.pmenu-chip'));
          const brokenAll = [...hGestChips, ...hMulChips].filter(a => !document.getElementById(a.getAttribute('href').slice(1))).length;
          const csG = getComputedStyle(hGest.querySelector('summary'));
          const csM = getComputedStyle(hMul.querySelector('summary'));
          return {
            ok: !hGest.open && !mGest.open && !hMul.open && !mMul.open &&
              hGestChips.length === 23 && mGestChips.length === 23 &&
              hMulChips.length === 25 && mMulChips.length === 25 &&
              brokenAll === 0 &&
              csG.color === 'rgb(157, 23, 77)' && csM.color === 'rgb(131, 24, 67)',
            hGestCount: hGestChips.length,
            hMulCount: hMulChips.length,
            brokenAll,
            gestColor: csG.color,
            mulherColor: csM.color,
          };
        });
        assertCheck(`C-${vp.name}`, 'Toggles Gestantes (23) e Saúde da Mulher (25) no Menu e na Home com 0 âncoras quebradas', gestMulherCheck.ok, JSON.stringify(gestMulherCheck));

        // C10: .fav-top-btn contador 0 -> 1 -> 0 + abrir/fechar #prescsos-fav-modal + favoritar Prescrição, Exame e PrescIA
        await page.evaluate(() => window.psClearAllFavorites && window.psClearAllFavorites());
        const c0 = await page.evaluate(() => document.querySelector('#ps-home-screen .fav-top-count')?.textContent?.trim());
        // 1) Favorite a card via modal heart button -> count 0 -> 1
        await page.evaluate(() => window.openMenuModal('card-pre-eclampsia-e-eclampsia-febrasgo-rbehg-2026-adult'));
        await page.waitForTimeout(80);
        await page.click('#ps-modal-fav-btn');
        await page.waitForTimeout(80);
        const c1 = await page.evaluate(() => document.querySelector('#ps-home-screen .fav-top-count')?.textContent?.trim());
        // Unfavorite via card's own .rx-fav-btn -> count 1 -> 0
        await page.click('#ps-modal-body .rx-fav-btn');
        await page.waitForTimeout(80);
        const cBack0 = await page.evaluate(() => document.querySelector('#ps-home-screen .fav-top-count')?.textContent?.trim());
        // Re-favorite card + favorite Saúde da Mulher card + Exam + PrescIA
        await page.click('#ps-modal-fav-btn');
        await page.evaluate(() => window.toggleFavoriteCard('card-endometriose-febrasgo-adult'));
        await page.evaluate(() => window.openMenuModal('capXX'));
        await page.waitForTimeout(100);
        const exFavOk = await page.evaluate(() => {
          const btn = document.querySelector('#ps-modal-body .ex-card .ps-item-fav-btn');
          if (!btn) return false;
          btn.click();
          return btn.classList.contains('is-fav');
        });
        await page.evaluate(() => window.closeSubpageModal && window.closeSubpageModal());
        await page.waitForTimeout(80);
        // Click pink .fav-top-btn on Home -> opens #prescsos-fav-modal
        await page.click('#ps-home-screen .fav-top-btn');
        await page.waitForTimeout(100);
        const favModalCheck = await page.evaluate(() => {
          const m = document.getElementById('prescsos-fav-modal');
          const isOpen = !!m?.classList.contains('open');
          const rowsAll = document.querySelectorAll('#ps-fav-list-body .ps-fav-row').length;
          window.psSetFavCat('mulher');
          const rowsMulher = document.querySelectorAll('#ps-fav-list-body .ps-fav-row').length;
          window.psSetFavCat('all');
          const rmBtn = document.querySelector('#ps-fav-list-body .ps-fav-rm');
          if (rmBtn) rmBtn.click();
          const rowsAfterRm = document.querySelectorAll('#ps-fav-list-body .ps-fav-row').length;
          window.closeFavoritesModal();
          const closedOk = !m?.classList.contains('open');
          window.psClearAllFavorites();
          const finalCount = document.querySelector('#ps-home-screen .fav-top-count')?.textContent?.trim();
          return { isOpen, rowsAll, rowsMulher, rowsAfterRm, closedOk, finalCount };
        });
        const c10Ok = c0 === '0' && c1 === '1' && cBack0 === '0' && exFavOk &&
          favModalCheck.isOpen && favModalCheck.rowsAll === 3 && favModalCheck.rowsMulher === 1 &&
          favModalCheck.rowsAfterRm === 2 && favModalCheck.closedOk && favModalCheck.finalCount === '0';
        assertCheck(`C-${vp.name}`, 'Favoritos v193: contador 0→1→0, #prescsos-fav-modal abrir/fechar, filtros (Mulher/Gest/Exame) e remoção', c10Ok, JSON.stringify({ c0, c1, cBack0, exFavOk, favModalCheck }));
      }

      // [A] Final zero console.error / pageerror check AFTER all interactions in this viewport
      assertCheck(`A-${vp.name}`, '0 console.error ao carregar e interagir', consoleErrors.length === 0, consoleErrors.join(' | '));
      assertCheck(`A-${vp.name}`, '0 pageerror ao carregar e interagir', pageErrors.length === 0, pageErrors.join(' | '));

      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log('\n================================================================');
  console.log(`RESUMO FINAL QA BRUTO v192: ${passCount} PASS | ${failCount} FAIL | TOTAL: ${passCount + failCount}`);
  console.log('================================================================');
  if (failCount > 0) {
    console.error('DEPLOY BLOQUEADO: corrija todas as falhas acima antes de publicar.');
    process.exit(1);
  }
}

run().catch(err => {
  console.error('ERRO INESPERADO NA SUÍTE QA:', err);
  process.exit(2);
});
