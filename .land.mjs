import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--font-render-hinting=none','--lang=ar']});
const errors=[];
for (const v of ['v1','v2','v3']) {
  for (const [w,h,dsf,tag] of [[1440,900,1.5,'1440'],[390,844,2,'390']]) {
    const p=await b.newPage();
    await p.setViewport({width:w,height:h,deviceScaleFactor:dsf});
    p.on('pageerror',e=>errors.push(v+' '+e.message));
    p.on('console',m=>{if(m.type()==='error')errors.push(v+' CONSOLE '+m.text());});
    await p.goto(`http://localhost:3000/landing/${v}.html`,{waitUntil:'networkidle2'});
    await p.evaluate(()=>document.fonts.ready);
    await sleep(900);
    await p.screenshot({path:`/downloads/land-${v}-${tag}.png`, fullPage:true});
    await p.close();
  }
}
console.log(JSON.stringify({errors:errors.slice(0,6)}));
await b.close();
