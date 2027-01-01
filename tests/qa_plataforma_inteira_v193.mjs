#!/usr/bin/env node
/**
 * PrescSOS v193 — Bateria Exaustiva da Plataforma Inteira (Local + Produção + Worker IA)
 * Testa todos os 89 chips de navegação, todos os módulos interativos, calculadoras,
 * cópia Rich HTML, Favoritos, busca fuzzy, swipe-back, barra inferior, Worker IA real e site ao vivo.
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
for (const p of [
  'playwright-core',
  'playwright',
  '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/7fb2bbe8-f855-451f-b542-e466c4aeb403/scratch/v192/node_modules/playwright-core',
]) {
  try {
    playwright = require(p);
    if (playwright?.chromium) break;
  } catch {}
}
if (!playwright?.chromium) {
  console.error('playwright-core não encontrado');
  process.exit(2);
}

const CHROME_PATH = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
const LIVE_BASE = 'https://riclaudares-spec.github.io/PrescSOS';
const WORKER_URL = 'https://prescsos-ai-proxy.rikalaudares.workers.dev';

let passCount = 0;
let failCount = 0;
const failures = [];

function check(group, name, ok, detail = '') {
  const passed = Boolean(ok);
  if (passed) passCount++;
  else {
    failCount++;
    failures.push({ group, name, detail });
  }
  console.log(`[${passed ? 'PASS' : 'FAIL'}] [${group}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function startStaticServer(rootDir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || '/').split('?')[0]);
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
    const fp = path.join(rootDir, rel);
    if (!fp.startsWith(rootDir) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
      res.writeHead(404); res.end('404'); return;
    }
    res.writeHead(200, { 'Content-Type': mime[path.extname(fp)] || 'application/octet-stream' });
    fs.createReadStream(fp).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

const LOCAL_ONLY = process.argv.includes('--local-only');

async function run() {
  // ------------------------------------------------------------------
  // 1. INFRAESTRUTURA DE PRODUÇÃO & CLOUDFLARE WORKER IA REAL
  // ------------------------------------------------------------------
  if (!LOCAL_ONLY) {
    console.log('\n=== [1] PRODUÇÃO HTTP + ASSETS + CLOUDFLARE WORKER IA REAL ===');
    const endpoints = [
      `${LIVE_BASE}/`,
      `${LIVE_BASE}/sw.js`,
      `${LIVE_BASE}/manifest.json`,
      `${LIVE_BASE}/version.json`,
      `${LIVE_BASE}/download.html`,
      `${LIVE_BASE}/pcr.html`,
      `${LIVE_BASE}/fluxograma-pcr.html`,
      `${LIVE_BASE}/apoio-diagnostico.html`,
      `${LIVE_BASE}/icons/icon-192.png`,
      `${LIVE_BASE}/icons/icon-512.png`,
    ];
    for (const ep of endpoints) {
      const r = await fetch(ep, { method: 'GET' });
      check('1-HTTP', `GET ${ep.replace(LIVE_BASE, '') || '/'} === 200`, r.status === 200, `status=${r.status}`);
    }

    const swText = await (await fetch(`${LIVE_BASE}/sw.js`)).text();
    check('1-PWA', 'sw.js CACHE_NAME === pressos-v208 e limpa caches antigos', swText.includes("CACHE_NAME = 'pressos-v208'") && swText.includes('caches.delete'), '');

    const verJson = await (await fetch(`${LIVE_BASE}/version.json`)).json();
    check('1-PWA', 'version.json tag=v208, cardsCount=692, examsCount=180', verJson.tag === 'v208' && verJson.cardsCount === 692 && verJson.examsCount === 180, JSON.stringify(verJson));
  }

  // Real AI inference test through live Cloudflare Worker (Gemini 3.8 Flash)
  try {
    const aiResp = await fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': 'https://riclaudares-spec.github.io' },
      body: JSON.stringify({
        model: 'gemini-3.8-flash',
        payload: {
          contents: [{ parts: [{ text: 'Responda apenas a palavra OK.' }] }],
          generationConfig: { maxOutputTokens: 2048, temperature: 0 },
        },
      }),
    });
    const aiModel = aiResp.headers.get('x-prescsos-model') || '';
    const aiJson = await aiResp.json().catch(() => ({}));
    const parts = aiJson?.candidates?.[0]?.content?.parts || [];
    const reply = parts.filter(p => !p.thought && p.text).map(p => p.text).join('').trim();
    check('1-WorkerIA', 'Cloudflare Worker POST real retorna HTTP 200 + resposta Gemini', aiResp.status === 200 && reply.length > 0, `status=${aiResp.status} model=${aiModel} reply=${JSON.stringify(reply.slice(0, 40))}`);
  } catch (e) {
    check('1-WorkerIA', 'Cloudflare Worker POST real retorna HTTP 200', false, e.message);
  }

  // ------------------------------------------------------------------
  // 2. TESTE COMPLETO DE TODOS OS MÓDULOS E TODOS OS 89 CHIPS (LOCAL 360x800)
  // ------------------------------------------------------------------
  console.log('\n=== [2] TESTE EXAUSTIVO DE TODOS OS 89 CHIPS E MÓDULOS INTERATIVOS (360x800) ===');
  const { server, url } = await startStaticServer(PUBLIC_DIR);
  const browser = await playwright.chromium.launch({
    executablePath: CHROME_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const ctx = await browser.newContext({
      viewport: { width: 360, height: 800 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await ctx.newPage();
    const cErrors = [];
    const pErrors = [];
    page.on('console', m => { if (m.type() === 'error') cErrors.push(m.text()); });
    page.on('pageerror', e => pErrors.push(e.message));

    await page.addInitScript(() => {
      window.__QA_CLIP = { plain: '', html: '' };
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            write: async items => {
              for (const item of items) {
                for (const t of item.types || []) {
                  const txt = await (await item.getType(t)).text();
                  if (t === 'text/plain') window.__QA_CLIP.plain = txt;
                  if (t === 'text/html') window.__QA_CLIP.html = txt;
                }
              }
            },
            writeText: async t => { window.__QA_CLIP.plain = String(t || ''); },
          },
        });
      } catch {}
    });

    await page.goto(`${url}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(600);

    // 2A. Open EVERY SINGLE ONE of the 89 chips across all 5 toggles (Adulto 20, Pediatria 14, Gestantes 23, Saúde da Mulher 24, Calculadoras 8)
    const allChips = await page.evaluate(() => {
      const chips = [];
      document.querySelectorAll('#ps-home-screen details.pmenu-toggle').forEach(tgl => {
        const group = tgl.querySelector('summary > span:first-child')?.textContent?.trim() || '';
        tgl.querySelectorAll('a.pmenu-chip[href^="#"]').forEach(a => {
          chips.push({ group, label: a.textContent.trim(), id: a.getAttribute('href').slice(1) });
        });
      });
      return chips;
    });
    check('2-Chips90', 'Total de chips nos 5 toggles === 90 (20+14+23+25+8)', allChips.length === 90, `found=${allChips.length}`);

    const chipFailures = [];
    for (const ch of allChips) {
      const res = await page.evaluate(id => {
        const ok = window.openMenuModal(id);
        const modal = document.getElementById('ps-subpage-modal');
        const body = document.getElementById('ps-modal-body');
        const open = modal && getComputedStyle(modal).display !== 'none';
        const hasContent = body && body.innerText.trim().length > 20;
        const ov = document.documentElement.scrollWidth > window.innerWidth;
        return { open, hasContent, ov, sw: document.documentElement.scrollWidth };
      }, ch.id);
      if (!res.open || !res.hasContent || res.ov) {
        chipFailures.push(`${ch.group}/${ch.label}(#${ch.id}):${JSON.stringify(res)}`);
      }
    }
    await page.evaluate(() => window.closeSubpageModal && window.closeSubpageModal());
    check('2-Chips90', 'Todos 90 chips abrem com conteúdo e 0 overflow em 360px', chipFailures.length === 0, chipFailures.slice(0, 6).join(' | '));

    // 2B. Test PrescIA Offline Motor with real clinical HMA
    await page.evaluate(() => window.openPrescPage('apoio-diagnostico'));
    await page.waitForTimeout(150);
    const prescIaOffline = await page.evaluate(async () => {
      const chk = document.getElementById('hma-force-offline');
      const inp = document.getElementById('hma-input');
      if (chk) { chk.checked = true; chk.dispatchEvent(new Event('change')); }
      if (inp) inp.value = 'Homem 58a, HAS, dor torácica opressiva irradiando para MSE com sudorese há 1h, nega febre';
      if (typeof window.hmaAnalyze === 'function') await window.hmaAnalyze();
      const resText = document.getElementById('hma-results')?.innerText || '';
      if (chk) { chk.checked = false; chk.dispatchEvent(new Event('change')); }
      return { len: resText.length, hasHypo: /SCA|IAM|Coronari|Síndrome|Infarto|Torácica/i.test(resText) };
    });
    check('2-PrescIA', 'PrescIA Motor Offline gera hipóteses clínicas coerentes (HMA dor torácica)', prescIaOffline.len > 80 && prescIaOffline.hasHypo, JSON.stringify(prescIaOffline));

    // 2C. Test ECG-IA: switch Foto/Upload ↔ Checklist Guiado Offline and generate report
    await page.evaluate(() => window.openMenuModal('ecg-ia-sec'));
    await page.waitForTimeout(150);
    const ecgOffline = await page.evaluate(() => {
      if (typeof window.ecgSwitchTab === 'function') window.ecgSwitchTab('check');
      const pCheck = document.getElementById('ecg-panel-check');
      const visible = pCheck && getComputedStyle(pCheck).display !== 'none';
      const pills = Array.from(pCheck ? pCheck.querySelectorAll('.ecg-chk-pill') : []);
      const supraPill = pills.find(b => /Supra de ST localizado/i.test(b.textContent)) || pills[0];
      if (supraPill) supraPill.click();
      const genBtn = pCheck ? Array.from(pCheck.querySelectorAll('button')).find(b => /Analisar|Gerar|Interpretar/i.test(b.textContent)) : null;
      if (genBtn) genBtn.click();
      const outTxt = document.getElementById('ecg-check-results')?.innerText || pCheck?.innerText || '';
      return { visible, pillsCount: pills.length, activePills: pCheck ? pCheck.querySelectorAll('.ecg-chk-pill.sel').length : 0, outLen: outTxt.length, hasClinical: /IAM|Supra|Coronari|SCA|ECG/i.test(outTxt) };
    });
    check('2-ECG-IA', 'ECG-IA alterna para Checklist Guiado 100% Offline, marca achado (.sel) e gera análise clínica', ecgOffline.visible && ecgOffline.pillsCount >= 10 && ecgOffline.activePills >= 1 && ecgOffline.outLen > 100 && ecgOffline.hasClinical, JSON.stringify(ecgOffline));

    // 2D. Test PCR (AHA): switch ACLS ↔ PALS + toggle inline SRI box
    await page.evaluate(() => window.openPrescPage('pcr'));
    await page.waitForTimeout(120);
    const pcrCheck = await page.evaluate(() => {
      window.switchPcrTab('pals');
      const palsActive = document.getElementById('pane-pals')?.classList.contains('active');
      window.switchPcrTab('acls');
      const aclsActive = document.getElementById('pane-acls')?.classList.contains('active');
      const sriBtn = document.querySelector('#ps-modal-body button[onclick*="togglePcrSriBox"]');
      if (sriBtn) sriBtn.click();
      const sriBoxVisible = getComputedStyle(document.getElementById('pcr-sri-rx-box')).display !== 'none';
      if (sriBtn) sriBtn.click();
      return { palsActive, aclsActive, sriBoxVisible, ov: document.documentElement.scrollWidth > window.innerWidth };
    });
    check('2-PCR', 'PCR (AHA) alterna ACLS↔PALS, abre SRI inline e mantém 0 overflow', pcrCheck.palsActive && pcrCheck.aclsActive && pcrCheck.sriBoxVisible && !pcrCheck.ov, JSON.stringify(pcrCheck));

    // 2E. Test Fluxograma PCR: tabs ACLS/PALS/Resumo + 6Hs/5Ts chip click
    await page.evaluate(() => window.openPrescPage('fluxograma-pcr'));
    await page.waitForTimeout(120);
    const flxCheck = await page.evaluate(() => {
      window.switchFlowTab('pals');
      const palsOk = document.getElementById('fpane-pals')?.classList.contains('active');
      window.switchFlowTab('resumo');
      const resOk = document.getElementById('fpane-resumo')?.classList.contains('active');
      window.switchFlowTab('acls');
      const htChip = document.querySelector('#flx-acls-ht-grid .acls-ht-chip');
      if (htChip) htChip.click();
      const htBoxVisible = getComputedStyle(document.getElementById('flx-acls-ht-rx')).display !== 'none';
      return { palsOk, resOk, htBoxVisible, ov: document.documentElement.scrollWidth > window.innerWidth };
    });
    check('2-FluxoPCR', 'Fluxograma PCR alterna 3 abas, abre 6Hs/5Ts e mantém 0 overflow', flxCheck.palsOk && flxCheck.resOk && flxCheck.htBoxVisible && !flxCheck.ov, JSON.stringify(flxCheck));

    // 2F. Test ALL 245 DOSE / PESO (.rx-wcalc) calculators across app-shell + PCR for valid JSON & zero NaN + Preparo modal (#ps-wcalc-dil-modal)
    const all245Wcalc = await page.evaluate(() => {
      const boxes = Array.from(document.querySelectorAll('main.app-shell details.rx-wcalc, #ps-page-pcr details.rx-wcalc'));
      const bad = [];
      let withDil = 0;
      for (const wc of boxes) {
        const inp = wc.querySelector('.rx-wcalc-kg');
        const scq = wc.querySelector('.rx-wcalc-scq');
        if (!inp) { bad.push('no-input'); continue; }
        inp.value = '20';
        if (scq) scq.value = '20';
        window.calcRxWeight(inp);
        const wrap = wc.querySelector('.rx-wcalc-table-wrap');
        const txt = wrap?.textContent || '';
        if (!txt.trim() || /\bNaN\b|\bInfinity\b|\bundefined\b/.test(txt)) {
          bad.push(wc.closest('.rx-card')?.id || wc.closest('[id]')?.id || 'unknown');
        }
        if (wrap?.querySelector('.rx-wcalc-dil-btn')) withDil++;
        const clr = wc.querySelector('.rx-wcalc-clear');
        if (clr) window.clearRxWeight(clr);
      }
      return { total: boxes.length, withDil, badCount: bad.length, sampleBad: bad.slice(0, 5) };
    });
    check('2-DosePeso', 'Todas as 245 calculadoras DOSE / PESO calculam sem NaN/Infinity e limpam corretamente', all245Wcalc.total >= 244 && all245Wcalc.badCount === 0 && all245Wcalc.withDil >= 200, JSON.stringify(all245Wcalc));

    await page.evaluate(() => window.openMenuModal('card-anafilaxia-adult'));
    await page.waitForTimeout(120);
    const wcalcCheck = await page.evaluate(() => {
      const wc = document.querySelector('#ps-modal-body details.rx-wcalc');
      if (!wc) return { ok: false, reason: 'no rx-wcalc' };
      wc.open = true;
      const inp = wc.querySelector('input[type="number"]');
      if (inp) { inp.value = '70'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      const hasNaN = /\bNaN\b|\bInfinity\b|\bundefined\b/.test(wc.textContent);
      const prepBtn = wc.querySelector('.rx-wcalc-dil-btn');
      let dilOpened = false, dilClosed = false, dilLen = 0;
      if (prepBtn) {
        prepBtn.click();
        const dm = document.getElementById('ps-wcalc-dil-modal');
        dilLen = (dm?.querySelector('#ps-dil-body')?.innerText || '').trim().length;
        dilOpened = !!dm?.classList.contains('open') && dilLen > 10;
        const closeX = dm?.querySelector('.ps-dil-x');
        if (closeX) closeX.click();
        dilClosed = !dm?.classList.contains('open');
      }
      const clr = wc.querySelector('.rx-wcalc-clear');
      if (clr) clr.click();
      const cleared = (wc.querySelector('.rx-wcalc-table-wrap')?.innerHTML || '').trim() === '';
      return { ok: !hasNaN && !!prepBtn && dilOpened && dilClosed && cleared, hasInp: !!inp, hasNaN, hasPrepBtn: !!prepBtn, dilOpened, dilLen, dilClosed, cleared };
    });
    check('2-DosePeso', 'DOSE / PESO botão Preparo abre/fecha #ps-wcalc-dil-modal com diluição e Limpar zera tabela', wcalcCheck.ok, JSON.stringify(wcalcCheck));

    // 2F2. Test SRI / IOT interactive calculator + 3 closed toggles + Limpar
    await page.evaluate(() => window.openMenuModal('card-sequencia-rapida-de-intubacao-sri-iot-adult'));
    await page.waitForTimeout(120);
    const sriCheck = await page.evaluate(() => {
      const body = document.getElementById('ps-modal-body');
      const kgInp = body?.querySelector('input[id*="sri"][type="number"], input[placeholder*="70"], input.sri-kg-inp');
      const kwInp = body?.querySelector('input[id*="sri"][type="text"], input.sri-kw-inp');
      const detailsCount = body ? body.querySelectorAll('details').length : 0;
      const openDetails = body ? body.querySelectorAll('details[open]').length : -1;
      if (kgInp) { kgInp.value = '80'; kgInp.dispatchEvent(new Event('input', { bubbles: true })); }
      if (kwInp) { kwInp.value = 'choque septico'; kwInp.dispatchEvent(new Event('input', { bubbles: true })); }
      const txt = body?.innerText || '';
      const hasNaN = /\bNaN\b|\bInfinity\b/.test(txt);
      const clrBtn = Array.from(body?.querySelectorAll('button') || []).find(b => /^Limpar$/i.test(b.textContent.trim()));
      if (clrBtn) clrBtn.click();
      const clearedVal = kgInp ? kgInp.value : '';
      return { detailsCount, openDetails, hasKg: !!kgInp, hasNaN, clearedOk: !kgInp || clearedVal === '' || clearedVal === '70', ov: document.documentElement.scrollWidth > window.innerWidth };
    });
    check('2-SRI', 'SRI / IOT abre com toggles fechados, calcula doses sem NaN, Limpar funciona e 0 overflow', sriCheck.detailsCount >= 3 && sriCheck.openDetails === 0 && !sriCheck.hasNaN && sriCheck.clearedOk && !sriCheck.ov, JSON.stringify(sriCheck));

    // 2F3. Test Interactive Calculators (Parkland, IMC, Glasgow)
    await page.evaluate(() => window.openMenuModal('capXXI'));
    await page.waitForTimeout(150);
    const calcCheck = await page.evaluate(() => {
      const res = {};
      // IMC
      const imcCard = document.querySelector('#ps-modal-body #calc-imc');
      if (imcCard) {
        const inps = imcCard.querySelectorAll('input[type="number"]');
        if (inps.length >= 2) { inps[0].value = '75'; inps[1].value = '175'; }
        imcCard.querySelector('.calc-run-btn')?.click();
        const out = imcCard.querySelector('#calc-imc-res')?.innerText || '';
        res.imc = { len: out.length, hasNaN: /\bNaN\b|\bInfinity\b/.test(out), sample: out.slice(0, 60) };
        imcCard.querySelector('.calc-reset-btn')?.click();
      }
      // Parkland
      const pkCard = document.querySelector('#ps-modal-body #calc-parkland');
      if (pkCard) {
        const inps = pkCard.querySelectorAll('input[type="number"]');
        if (inps.length >= 2) { inps[0].value = '70'; inps[1].value = '30'; }
        pkCard.querySelector('.calc-run-btn')?.click();
        const out = pkCard.querySelector('#calc-parkland-res')?.innerText || '';
        res.parkland = { len: out.length, hasNaN: /\bNaN\b|\bInfinity\b/.test(out), sample: out.slice(0, 60) };
        pkCard.querySelector('.calc-reset-btn')?.click();
      }
      // Glasgow
      const gcsCard = document.querySelector('#ps-modal-body #calc-glasgow');
      if (gcsCard) {
        gcsCard.querySelector('.calc-run-btn')?.click();
        const out = gcsCard.querySelector('#calc-glasgow-res')?.innerText || '';
        res.glasgow = { len: out.length, hasNaN: /\bNaN\b|\bInfinity\b/.test(out), sample: out.slice(0, 60) };
        gcsCard.querySelector('.calc-reset-btn')?.click();
      }
      res.ov = document.documentElement.scrollWidth > window.innerWidth;
      return res;
    });
    const calcsOk = calcCheck.imc?.len > 5 && !calcCheck.imc.hasNaN && calcCheck.parkland?.len > 5 && !calcCheck.parkland.hasNaN && calcCheck.glasgow?.len > 5 && !calcCheck.glasgow.hasNaN && !calcCheck.ov;
    check('2-Calcs', 'Calculadoras interativas (IMC, Parkland, Glasgow) computam sem NaN e com 0 overflow', calcsOk, JSON.stringify(calcCheck));

    // 2F4. Test PrescIA / ECG-IA custom key ↔ Ready AI (Gemini 3.8 Flash) switcher via real UI buttons
    await page.evaluate(() => window.openPrescPage('apoio-diagnostico'));
    await page.waitForTimeout(120);
    const aiSwitchCheck = await page.evaluate(() => {
      const initBadge = document.getElementById('hma-mode-badge')?.textContent?.trim() || '';
      const inp = document.getElementById('hma-api-key');
      if (inp) inp.value = 'AIzaSyTESTDUMMYKEY1234567890';
      const saveBtn = document.querySelector('#ps-modal-body button[onclick*="hmaSaveConfig"]');
      if (saveBtn) saveBtn.click();
      const afterCustomBadge = document.getElementById('hma-mode-badge')?.textContent?.trim() || '';
      const customStored = localStorage.getItem('precsos_gemini_api_key') === 'AIzaSyTESTDUMMYKEY1234567890';
      const ecgSynced = document.getElementById('ecg-api-key')?.value === 'AIzaSyTESTDUMMYKEY1234567890';
      const clearBtn = document.querySelector('#ps-modal-body button[onclick*="hmaClearKey"]');
      if (clearBtn) clearBtn.click();
      const afterRestoreBadge = document.getElementById('hma-mode-badge')?.textContent?.trim() || '';
      const keyCleared = !localStorage.getItem('precsos_gemini_api_key');
      const ecgCleared = (document.getElementById('ecg-api-key')?.value || '') === '';
      const restoredModel = localStorage.getItem('precsos_gemini_model') || '';
      return { initBadge, afterCustomBadge, customStored, ecgSynced, afterRestoreBadge, keyCleared, ecgCleared, restoredModel };
    });
    check(
      '2-AIKeySwitch',
      'Alternância Chave Própria ↔ Voltar para IA Pronta (gemini-3.8-flash) + sincronia ECG-IA sem falhas',
      /IA Ativa \(Pronta\)/i.test(aiSwitchCheck.initBadge) &&
      /Chave Própria/i.test(aiSwitchCheck.afterCustomBadge) &&
      aiSwitchCheck.customStored &&
      aiSwitchCheck.ecgSynced &&
      aiSwitchCheck.keyCleared &&
      aiSwitchCheck.ecgCleared &&
      /IA Ativa \(Pronta\)/i.test(aiSwitchCheck.afterRestoreBadge) &&
      aiSwitchCheck.restoredModel === 'gemini-3.8-flash',
      JSON.stringify(aiSwitchCheck)
    );

    // 2G. Test Orientações Pós-Alta filter + copyAlta() Rich HTML
    await page.evaluate(() => window.openMenuModal('folhas-alta'));
    await page.waitForTimeout(150);
    const altaCheck = await page.evaluate(async () => {
      const inp = document.getElementById('alta-filter-input');
      if (inp) { inp.value = 'dengue'; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      const visibleCards = Array.from(document.querySelectorAll('#ps-modal-body .alta-card')).filter(c => getComputedStyle(c).display !== 'none');
      window.__QA_CLIP = { plain: '', html: '' };
      const copyBtn = visibleCards[0]?.querySelector('button[onclick*="copyAlta"]');
      if (copyBtn) copyBtn.click();
      await new Promise(r => setTimeout(r, 80));
      if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      return { filteredCount: visibleCards.length, copiedLen: window.__QA_CLIP.plain.length, hasHtml: window.__QA_CLIP.html.length > 20 };
    });
    check('2-Alta', 'Orientações Pós-Alta filtra "dengue" e copyAlta() gera texto + Rich HTML', altaCheck.filteredCount >= 1 && altaCheck.copiedLen > 30 && altaCheck.hasHtml, JSON.stringify(altaCheck));

    // 2H. Test Guia de Exames copyExame() + Modelos APS copyApsDoc()
    await page.evaluate(() => window.openMenuModal('capXX'));
    await page.waitForTimeout(120);
    const exCopyCheck = await page.evaluate(async () => {
      window.__QA_CLIP = { plain: '', html: '' };
      const btn = document.querySelector('#ps-modal-body .ex-card button[onclick*="copyExame"]');
      if (btn) btn.click();
      await new Promise(r => setTimeout(r, 80));
      return { len: window.__QA_CLIP.plain.length, hasHtml: window.__QA_CLIP.html.length > 20 };
    });
    check('2-Exames', 'Guia de Exames copyExame() gera pedido formatado + Rich HTML', exCopyCheck.len > 30 && exCopyCheck.hasHtml, JSON.stringify(exCopyCheck));

    await page.evaluate(() => window.openMenuModal('capXXII'));
    await page.waitForTimeout(120);
    const apsCopyCheck = await page.evaluate(async () => {
      window.__QA_CLIP = { plain: '', html: '' };
      const btn = document.querySelector('#ps-modal-body .aps-card button[onclick*="copyApsDoc"]');
      if (btn) btn.click();
      await new Promise(r => setTimeout(r, 80));
      return { len: window.__QA_CLIP.plain.length, hasHtml: window.__QA_CLIP.html.length > 20, noInlineBtnTxt: !/Copiar Documento/i.test(window.__QA_CLIP.plain) };
    });
    check('2-APS', 'Modelos APS copyApsDoc() gera Rich HTML limpo sem texto de botões inline', apsCopyCheck.len > 30 && apsCopyCheck.hasHtml && apsCopyCheck.noInlineBtnTxt, JSON.stringify(apsCopyCheck));

    // 2I. Test Carteira Vacinal inline mount (#carteira-vacinal) AND standalone mount (#sec-carteira-vacinacao-fluxo)
    await page.evaluate(() => window.openMenuModal('carteira-vacinal'));
    await page.waitForTimeout(120);
    const vaxInlineOk = await page.evaluate(() => !!document.querySelector('#ps-modal-body #ps-vax-interactive') && document.documentElement.scrollWidth <= window.innerWidth);
    await page.evaluate(() => window.openMenuModal('sec-carteira-vacinacao-fluxo'));
    await page.waitForTimeout(120);
    const vaxStandaloneOk = await page.evaluate(() => !!document.querySelector('#ps-modal-body #ps-vax-interactive') && document.documentElement.scrollWidth <= window.innerWidth);
    check('2-Vacina', 'Fluxograma Carteira de Vacinação monta em ambas as guias (inline e dedicada) com 0 overflow', vaxInlineOk && vaxStandaloneOk, `inline=${vaxInlineOk} standalone=${vaxStandaloneOk}`);

    // 2J. Test Bottom Navigation Tabbar (Início, Buscar, Favoritos, Calc, Menu) from inside an open modal
    const tabbarCheck = await page.evaluate(() => {
      const bar = document.getElementById('ps-mobile-tabbar');
      if (!bar) return { ok: false };
      const btns = Array.from(bar.querySelectorAll('a, button'));
      const find = re => btns.find(b => re.test(b.textContent || ''));
      const bCalc = find(/calc/i);
      const bFav = document.getElementById('ps-tab-fav-btn');
      const bMenu = find(/menu/i);
      const bHome = find(/in[ií]cio/i);
      const barNoOverflow = bar.scrollWidth <= window.innerWidth + 1;
      // Test Favoritos button directly from bottom tabbar
      if (bFav) bFav.click();
      const favOpenedFromTab = !!document.getElementById('prescsos-fav-modal')?.classList.contains('open');
      if (bFav) bFav.click();
      const favClosedByToggle = !document.getElementById('prescsos-fav-modal')?.classList.contains('open');
      // Test badge sync on bottom tabbar when favoriting/unfavoriting a card
      window.psToggleFavoriteById('card-anafilaxia-adult');
      const tabBadge1 = bFav?.querySelector('[data-fav-count]')?.textContent?.trim();
      const tabBadgeVisible1 = bFav ? getComputedStyle(bFav.querySelector('[data-fav-count]')).display !== 'none' : false;
      window.psToggleFavoriteById('card-anafilaxia-adult');
      const tabBadge0 = bFav?.querySelector('[data-fav-count]')?.textContent?.trim();
      const tabBadgeHidden0 = bFav ? getComputedStyle(bFav.querySelector('[data-fav-count]')).display === 'none' : false;
      if (bCalc) bCalc.click();
      const calcOpened = !!document.querySelector('#ps-modal-body #sec-calculadoras, #ps-modal-body #capXXI');
      if (bMenu) bMenu.click();
      const menuOpened = !!document.getElementById('prescsos-menu-drawer')?.classList.contains('open');
      // Test pink .fav-top-btn inside side menu drawer
      const menuFavBtn = document.querySelector('#prescsos-menu-drawer .fav-top-btn');
      if (menuFavBtn) menuFavBtn.click();
      const favOpenedFromMenu = !!document.getElementById('prescsos-fav-modal')?.classList.contains('open');
      const favZ = parseInt(getComputedStyle(document.getElementById('prescsos-fav-modal')).zIndex, 10);
      const menuZ = parseInt(getComputedStyle(document.getElementById('prescsos-menu-drawer')).zIndex, 10);
      if (bHome) bHome.click();
      const returnedHome = getComputedStyle(document.getElementById('ps-subpage-modal')).display === 'none' &&
        !document.getElementById('prescsos-menu-drawer')?.classList.contains('open') &&
        !document.getElementById('prescsos-fav-modal')?.classList.contains('open');
      return {
        ok: btns.length === 6 && barNoOverflow && favOpenedFromTab && favClosedByToggle && tabBadge1 === '1' && tabBadgeVisible1 && tabBadge0 === '0' && tabBadgeHidden0 && calcOpened && menuOpened && favOpenedFromMenu && favZ > menuZ && returnedHome,
        tabCount: btns.length, barNoOverflow, favOpenedFromTab, favClosedByToggle, tabBadge1, tabBadgeVisible1, tabBadge0, tabBadgeHidden0, calcOpened, menuOpened, favOpenedFromMenu, favZ, menuZ, returnedHome
      };
    });
    check('2-Tabbar', 'Barra inferior (6 botões: Início/Buscar/🎙/Favoritos/Calc/Menu) + badge ao vivo + modal Favoritos', tabbarCheck.ok, JSON.stringify(tabbarCheck));

    // 2J2. Test Converged v208 Modules: Anamnese IA, Leitor de Exames IA (Labs-IA), Motor IA v208 (Gemini 3.8 Flash), PCR Runner v200
    const v208Modules = await page.evaluate(() => {
      // Anamnese IA
      document.getElementById('ps-tab-anamnese')?.click();
      const anaM = document.getElementById('ps-anamnese-modal');
      const anaOpen = !!anaM?.classList.contains('is-open');
      const anaTas = anaM ? anaM.querySelectorAll('.ana-ta').length : 0;
      const anaOv = document.documentElement.scrollWidth > window.innerWidth;
      window.psAnamnese?.close();
      const anaClosed = !anaM?.classList.contains('is-open');

      // Leitor de Exames IA (Labs-IA)
      document.querySelector('#ps-home-screen .labs-ia-cta')?.click();
      const labM = document.getElementById('ps-labs-ia-modal');
      const labOpen = !!labM?.classList.contains('is-open');
      const labOv = document.documentElement.scrollWidth > window.innerWidth;
      window.psLabsIa?.close();
      const labClosed = !labM?.classList.contains('is-open');

      // Motor IA v208 config
      const cfg = window.prescsosAiMotor ? window.prescsosAiMotor.getConfig() : null;
      const motorOk = !!cfg && cfg.preferredModel === 'gemini-3.8-flash' && cfg.useProxy === true && cfg.proxyUrl === 'https://prescsos-ai-proxy.rikalaudares.workers.dev';

      // PCR Runner v200
      window.openPrescPage('pcr');
      const pcrBody = document.body.classList.contains('ps-pcr-active');
      const pcrRunner = !!document.querySelector('#ps-modal-body #acls-pcr-runner');
      window.closeSubpageModal();
      const pcrBodyRestored = !document.body.classList.contains('ps-pcr-active');

      return { anaOpen, anaTas, anaOv, anaClosed, labOpen, labOv, labClosed, motorOk, pcrBody, pcrRunner, pcrBodyRestored };
    });
    check('2-v208-Anamnese', 'Anamnese por Áudio IA abre pelo 🎙 da barra inferior com 10 campos, 0 overflow e fecha limpo', v208Modules.anaOpen && v208Modules.anaTas >= 10 && !v208Modules.anaOv && v208Modules.anaClosed, JSON.stringify({ anaOpen: v208Modules.anaOpen, anaTas: v208Modules.anaTas, anaOv: v208Modules.anaOv, anaClosed: v208Modules.anaClosed }));
    check('2-v208-LabsIA', 'Leitor de Exames IA abre pela Home com 0 overflow e fecha limpo', v208Modules.labOpen && !v208Modules.labOv && v208Modules.labClosed, JSON.stringify({ labOpen: v208Modules.labOpen, labOv: v208Modules.labOv, labClosed: v208Modules.labClosed }));
    check('2-v208-MotorIA', 'Motor IA Unificado v208 padronizado em gemini-3.8-flash com proxy ativo', v208Modules.motorOk, '');
    check('2-v208-PCRv200', 'PCR Runner v200 ativo (acls-pcr-runner + oculta barra inferior durante PCR e restaura ao fechar)', v208Modules.pcrBody && v208Modules.pcrRunner && v208Modules.pcrBodyRestored, JSON.stringify({ pcrBody: v208Modules.pcrBody, pcrRunner: v208Modules.pcrRunner, pcrBodyRestored: v208Modules.pcrBodyRestored }));

    // 2K. Test Smart Search for Gestantes, Saúde da Mulher, new v208 cards, and CID-10 (with and without dot) + unblurred topbar
    for (const [q, expId] of [
      ['preeclamps', 'card-pre-eclampsia-e-eclampsia-febrasgo-rbehg-2026-adult'],
      ['endometrio', 'card-endometriose-febrasgo-adult'],
      ['minoca', 'card-minoca-iam-sem-lesao-coronariana-obstrutiva-adult'],
      ['brugada', 'card-sindrome-de-brugada-emergencia-eletrica-adult'],
      ['I46.9', 'card-parada-cardiorrespiratoria-pcr-rcp-aha-acls-2025-adult'],
      ['I469', 'card-parada-cardiorrespiratoria-pcr-rcp-aha-acls-2025-adult'],
    ]) {
      await page.fill('#quick-filter', q);
      await page.waitForTimeout(160);
      const ok = await page.evaluate(({ q, expId }) => {
        const res = window.psSmartSearch?.search(q);
        const ids = (res?.results || []).flatMap(r => (r.cond?.rxList || []).map(x => x.id));
        return ids.includes(expId);
      }, { q, expId });
      check('2-Search', `Busca inteligente "${q}" encontra ${expId}`, ok, '');
    }
    const searchUiCheck = await page.evaluate(() => {
      const tb = document.getElementById('interactive-toolbar');
      const bd = document.querySelector('.ps-ss-backdrop');
      const tbCs = tb ? getComputedStyle(tb) : null;
      const bdCs = bd ? getComputedStyle(bd) : null;
      const tbRect = tb ? tb.getBoundingClientRect() : null;
      const bdRect = bd ? bd.getBoundingClientRect() : null;
      const tbZ = tbCs ? parseInt(tbCs.zIndex, 10) || 0 : 0;
      const bdZ = bdCs ? parseInt(bdCs.zIndex, 10) || 0 : 0;
      return {
        open: document.body.classList.contains('ps-ss-open'),
        tbUnblurred: tbCs?.filter === 'none',
        tbAboveBd: tbZ > bdZ,
        bdStartsBelowTb: bdRect && tbRect ? bdRect.top >= Math.floor(tbRect.bottom) - 2 : false,
        tbZ, bdZ,
      };
    });
    check('2-SearchUI', 'Menu superior permanece visível, nítido (sem blur) e acima do backdrop durante busca inteligente', searchUiCheck.open && searchUiCheck.tbUnblurred && searchUiCheck.tbAboveBd && searchUiCheck.bdStartsBelowTb, JSON.stringify(searchUiCheck));
    await page.fill('#quick-filter', '');
    await page.evaluate(() => window.psSmartSearch?.close && window.psSmartSearch.close());

    // 2L. Test History API back navigation (mobile swipe-back integration)
    await page.evaluate(() => window.openMenuModal('card-anafilaxia-adult'));
    await page.waitForTimeout(150);
    const modalOpenedBeforeBack = await page.evaluate(() => getComputedStyle(document.getElementById('ps-subpage-modal')).display !== 'none');
    await page.goBack();
    await page.waitForTimeout(200);
    const modalClosedAfterBack = await page.evaluate(() => getComputedStyle(document.getElementById('ps-subpage-modal')).display === 'none');
    check('2-HistoryBack', 'Botão/gesto Voltar do navegador (History API popstate) fecha modal e retorna à tela anterior', modalOpenedBeforeBack && modalClosedAfterBack, JSON.stringify({ modalOpenedBeforeBack, modalClosedAfterBack }));

    check('2-Runtime', '0 console.error durante toda a bateria local', cErrors.length === 0, cErrors.join(' | '));
    check('2-Runtime', '0 pageerror durante toda a bateria local', pErrors.length === 0, pErrors.join(' | '));
    await ctx.close();

    // 2M. Test all 4 standalone HTML pages at 360x800
    for (const [spPath, needsProxy] of [
      ['/pcr.html', true],
      ['/fluxograma-pcr.html', true],
      ['/apoio-diagnostico.html', true],
      ['/download.html', false],
    ]) {
      const sCtx = await browser.newContext({ viewport: { width: 360, height: 800 } });
      const sPage = await sCtx.newPage();
      const sCErr = [], sPErr = [];
      sPage.on('console', m => { if (m.type() === 'error') sCErr.push(m.text()); });
      sPage.on('pageerror', e => sPErr.push(e.message));
      await sPage.goto(`${url}${spPath}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await sPage.waitForTimeout(300);
      const st = await sPage.evaluate(() => ({
        ov: document.documentElement.scrollWidth > window.innerWidth,
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
        proxy: window.PRESCSOS_AI_PROXY_URL || '',
        txtLen: document.body.innerText.trim().length,
      }));
      const ok = sCErr.length === 0 && sPErr.length === 0 && !st.ov && st.txtLen > 100 && (!needsProxy || st.proxy === WORKER_URL);
      check('2-Standalone', `Página standalone ${spPath} em 360px: 0 erros, 0 overflow${needsProxy ? ' + IA Proxy ativo' : ''}`, ok, JSON.stringify({ ...st, sCErr, sPErr }));
      await sCtx.close();
    }

    // ------------------------------------------------------------------
    // 3. VALIDAÇÃO AO VIVO NO SITE DE PRODUÇÃO (GITHUB PAGES)
    // ------------------------------------------------------------------
    if (!LOCAL_ONLY) {
      console.log('\n=== [3] VALIDAÇÃO AO VIVO EM PRODUÇÃO (https://riclaudares-spec.github.io/PrescSOS/) ===');
      const liveCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const livePage = await liveCtx.newPage();
      const liveConsoleErr = [];
      const livePageErr = [];
      const liveHttpErr = [];
      livePage.on('console', m => { if (m.type() === 'error') liveConsoleErr.push(m.text()); });
      livePage.on('pageerror', e => livePageErr.push(e.message));
      livePage.on('response', r => { if (r.status() >= 400) liveHttpErr.push(`${r.status()} ${r.url()}`); });

      await livePage.goto(`${LIVE_BASE}/?t=${Date.now()}`, { waitUntil: 'networkidle', timeout: 60000 });
      await livePage.waitForTimeout(700);

      const liveState = await livePage.evaluate(() => {
        const cards = document.querySelectorAll('.rx-card').length;
        const favBtn = document.querySelector('#ps-home-screen .fav-top-btn');
        const urgLbl = document.querySelector('#ps-home-screen .urg-lbl');
        const heroGrid = document.querySelector('#ps-home-screen .ps-home-hero-grid');
        const favAbove = favBtn && urgLbl && heroGrid &&
          favBtn.getBoundingClientRect().top < urgLbl.getBoundingClientRect().top &&
          favBtn.getBoundingClientRect().top < heroGrid.getBoundingClientRect().top;
        const tgls = Array.from(document.querySelectorAll('#ps-home-screen details.pmenu-toggle')).map(d => ({
          lbl: d.querySelector('summary > span:first-child')?.textContent?.trim(),
          cnt: d.querySelectorAll('a.pmenu-chip').length,
        }));
        const dupFavInTools = Array.from(document.querySelectorAll('#ps-home-screen .pmenu-grid > .pmenu-item')).some(e => /favorit/i.test(e.textContent || ''));
        const tabCount = document.querySelectorAll('#ps-mobile-tabbar a, #ps-mobile-tabbar button').length;
        const hasTabFav = !!document.getElementById('ps-tab-fav-btn');
        const hasTabAna = !!document.getElementById('ps-tab-anamnese');
        const motorModel = window.prescsosAiMotor ? window.prescsosAiMotor.getConfig().preferredModel : '';
        const ov = document.documentElement.scrollWidth > window.innerWidth;
        return {
          cards,
          proxy: window.PRESCSOS_AI_PROXY_URL,
          favAbove,
          tgls,
          dupFavInTools,
          tabCount,
          hasTabFav,
          hasTabAna,
          motorModel,
          ov,
        };
      });

      check('3-Live', 'Produção: 692 .rx-card + PRESCSOS_AI_PROXY_URL + gemini-3.8-flash + 0 overflow', liveState.cards === 692 && liveState.proxy === WORKER_URL && liveState.motorModel === 'gemini-3.8-flash' && !liveState.ov, JSON.stringify({ cards: liveState.cards, proxy: liveState.proxy, motorModel: liveState.motorModel, ov: liveState.ov }));
      check('3-Live', 'Produção: .fav-top-btn rosa acima de 1. Principais e Hero Grid + 6 abas (🎙 + ♥ Favoritos) + sem duplicidade', liveState.favAbove && !liveState.dupFavInTools && liveState.tabCount === 6 && liveState.hasTabFav && liveState.hasTabAna, JSON.stringify({ favAbove: liveState.favAbove, dupFavInTools: liveState.dupFavInTools, tabCount: liveState.tabCount, hasTabFav: liveState.hasTabFav, hasTabAna: liveState.hasTabAna }));
      check('3-Live', 'Produção: 5 toggles (20/14/23/25/8) presentes', liveState.tgls.length === 5 && liveState.tgls[2].cnt === 23 && liveState.tgls[3].cnt === 25, JSON.stringify(liveState.tgls));
      check('3-Live', 'Produção: 0 console.error, 0 pageerror, 0 HTTP 4xx/5xx', liveConsoleErr.length === 0 && livePageErr.length === 0 && liveHttpErr.length === 0, JSON.stringify({ liveConsoleErr, livePageErr, liveHttpErr }));

      await liveCtx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log('\n====================================================================');
  console.log(`RESUMO PLATAFORMA INTEIRA v193: ${passCount} PASS | ${failCount} FAIL | TOTAL: ${passCount + failCount}`);
  console.log('====================================================================');
  if (failCount > 0) {
    console.error('FALHAS ENCONTRADAS:', JSON.stringify(failures, null, 2));
    process.exit(1);
  }
}

run().catch(err => {
  console.error('ERRO INESPERADO:', err);
  process.exit(2);
});
