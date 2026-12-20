import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const P = {
  ink: `:root{--ground:#e6e9ef;--surface:#fbfcfe;--surface-2:#f1f4f9;--surface-3:#e2e7f0;--elevated:#ffffff;
    --secondary:#0f1b33;--on-dark:#eaf0fb;--on-dark-muted:rgba(234,240,251,.62);
    --ink:#0d1421;--ink-2:#3a4354;--muted:#5a6474;
    --line:#c9d1de;--line-2:#a4afc2;
    --accent:#12369b;--accent-2:#1743bd;--accent-soft:#dce4f8;--accent-ink:#ffffff;
    --radius:12px;--radius-sm:8px;--radius-lg:16px;--ring:0 0 0 3px rgba(18,54,155,.18);}`,
  ember: `:root{--ground:#e9e2d7;--surface:#fdfbf7;--surface-2:#f5efe4;--surface-3:#e8e0d1;--elevated:#ffffff;
    --secondary:#231e19;--on-dark:#f6efe6;--on-dark-muted:rgba(246,239,230,.62);
    --ink:#171310;--ink-2:#463d34;--muted:#5f564a;
    --line:#d8cebd;--line-2:#b8ab97;
    --accent:#a8380f;--accent-2:#bf4415;--accent-soft:#f7e1d4;--accent-ink:#ffffff;
    --radius:12px;--radius-sm:8px;--radius-lg:16px;--ring:0 0 0 3px rgba(168,56,15,.18);}`,
  wine: `:root{--ground:#ebe3e1;--surface:#fdfbfa;--surface-2:#f6eeed;--surface-3:#e9dfdd;--elevated:#ffffff;
    --secondary:#2a1218;--on-dark:#f7edee;--on-dark-muted:rgba(247,237,238,.62);
    --ink:#190f12;--ink-2:#46383b;--muted:#605153;
    --line:#dbcbcb;--line-2:#bfa7a8;
    --accent:#7a1f36;--accent-2:#8e2742;--accent-soft:#f0dee3;--accent-ink:#ffffff;
    --radius:12px;--radius-sm:8px;--radius-lg:16px;--ring:0 0 0 3px rgba(122,31,54,.18);}`,
  forest: `:root{--ground:#e4dfd0;--surface:#fbfaf6;--surface-2:#f2eee4;--surface-3:#e6e1d2;--elevated:#ffffff;
    --secondary:#0d2b24;--on-dark:#eef4f0;--on-dark-muted:rgba(238,244,240,.64);
    --ink:#10140f;--ink-2:#3b443c;--muted:#57625a;
    --line:#d6d0bd;--line-2:#b9b19b;
    --accent:#07543c;--accent-2:#0a6a4b;--accent-soft:#dfece5;--accent-ink:#ffffff;
    --radius:12px;--radius-sm:8px;--radius-lg:16px;--ring:0 0 0 3px rgba(7,84,60,.18);}`
};
const FRAME = `
  /* نفس الفريم في الأربعة: حدود أوضح، فواصل صفوف حقيقية، كتل بتحمل وزن */
  .cart-wrap, .panel { border-color: var(--line-2) !important; }
  .cart-row { border-bottom: 1.5px solid var(--line-2); }
  .cart-head { border-bottom: 2px solid var(--line-2) !important; }
  .topbar { border-bottom: 2px solid rgba(0,0,0,.45); }
`;
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const errors=[];
const page=await browser.newPage();
await page.setViewport({width:1440,height:900,deviceScaleFactor:2});
page.on('pageerror',e=>errors.push('PAGEERROR '+e.message));
await page.goto('http://localhost:3000',{waitUntil:'networkidle2'});
await sleep(900);
await page.click('.tab[data-view="shift"]'); await sleep(700);
if(await page.$('#openingCash')){ await page.evaluate(()=>{document.querySelector('#openingCash').value='500';}); await (await page.$('#openShiftBtn')).click(); await sleep(1000); }
await page.click('.tab[data-view="sale"]'); await sleep(500);
const add=async(q)=>{ await page.click('#searchInput'); await page.evaluate(()=>{document.querySelector('#searchInput').value='';}); await page.type('#searchInput',q,{delay:8}); await sleep(420); await page.evaluate(()=>{const r=document.querySelector('#searchResults .result'); if(r) r.click();}); await sleep(260); };
for (const q of ['أرز','لبن','جبنة رومي','سكر','شطة']) await add(q);
await page.evaluate(()=>document.querySelector('#searchInput').blur()); await sleep(2600);
// نختار صف واحد عشان الحالة المختارة تبان في الأربعة بنفس الشكل
await page.evaluate(()=>{ const rows=document.querySelectorAll('.cart-row'); if(rows[1]) rows[1].click(); });
await sleep(400);
for (const [k,css] of Object.entries(P)) {
  await page.evaluate((c)=>{ let s=document.getElementById('dir-css'); if(!s){s=document.createElement('style');s.id='dir-css';document.head.appendChild(s);} s.textContent=c; }, css+FRAME);
  await sleep(450);
  await page.screenshot({path:`/downloads/dir-${k}.png`});
  console.log('shot',k);
}
console.log(JSON.stringify({errors:errors.slice(0,5)}));
await browser.close();
