import puppeteer from 'puppeteer-core';
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage']});
for (const v of ['v1','v2','v3']) {
  const p=await b.newPage();
  await p.setViewport({width:390,height:844,deviceScaleFactor:1});
  await p.goto(`http://localhost:3000/landing/${v}.html`,{waitUntil:'networkidle2'});
  const out=await p.evaluate(()=>{
    const w=document.documentElement.clientWidth;
    const bad=[];
    document.querySelectorAll('*').forEach(el=>{
      const r=el.getBoundingClientRect();
      if (r.width>w+1 || r.right>w+1 || r.left<-1) bad.push(el.tagName+'.'+el.className+' w='+Math.round(r.width)+' right='+Math.round(r.right)+' left='+Math.round(r.left));
    });
    return {w, scroll: document.documentElement.scrollWidth, bad: bad.slice(0,8)};
  });
  console.log(v, JSON.stringify(out));
  await p.close();
}
await b.close();
