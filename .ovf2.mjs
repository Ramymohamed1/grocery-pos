import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar']});
for(const v of ['v1','v2','v3']){
  const p=await b.newPage();
  await p.setViewport({width:390,height:844,deviceScaleFactor:1});
  await p.goto(`http://localhost:3000/landing/${v}.html`,{waitUntil:'networkidle2'});
  await p.evaluate(()=>document.fonts.ready); await sleep(500);
  const r=await p.evaluate(()=>{
    const vw=document.documentElement.clientWidth;
    const out=[];
    document.querySelectorAll('*').forEach(el=>{
      const b=el.getBoundingClientRect();
      if(b.width>vw+1 || b.left<-1 || b.right>vw+1){
        out.push({tag:el.tagName.toLowerCase(),cls:(el.className&&el.className.toString().slice(0,40))||'',left:Math.round(b.left),right:Math.round(b.right),w:Math.round(b.width)});
      }
    });
    return {vw, sw:document.documentElement.scrollWidth, bw:document.body.scrollWidth, items:out.slice(0,25)};
  });
  console.log(v, JSON.stringify(r,null,1));
  await p.close();
}
await b.close();
