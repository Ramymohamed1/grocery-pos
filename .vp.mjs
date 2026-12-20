import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
for(const v of ['v1','v2','v3']){
  const p=await b.newPage();
  await p.setViewport({width:390,height:844,deviceScaleFactor:2});
  await p.goto(`http://localhost:3000/landing/${v}.html`,{waitUntil:'networkidle2'});
  await p.evaluate(()=>document.fonts.ready); await sleep(800);
  await p.screenshot({path:`/downloads/vp-${v}-top.png`});
  await p.close();
}
await b.close(); console.log('ok');
