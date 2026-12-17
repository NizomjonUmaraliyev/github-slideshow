const {chromium}=require('playwright');const fs=require('fs');
const N='M19.5 46V18h8l9.5 14.6V18h7.5v28h-8l-9.5-14.6V46z';
const font=`@font-face{font-family:Onest;src:url(data:font/woff2;base64,${fs.readFileSync(__dirname+'/../fonts/node_modules/@fontsource/onest/files/onest-latin-700-normal.woff2').toString('base64')})}`;
const sq=(bg,fg)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="100%" height="100%"><rect width="64" height="64" fill="${bg}"/><path d="${N}" fill="${fg}"/></svg>`;
const circ=(bg,fg)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${bg}"/><path d="${N}" fill="${fg}"/></svg>`;
fs.writeFileSync(__dirname+'/noutgo-uz-mark.svg', circ('#0E0E0E','#FFFFFF'));
const lock=(bg,ink,inv)=>`<div style="width:1200px;height:400px;background:${bg};display:flex;align-items:center;justify-content:center;gap:40px"><div style="width:168px;height:168px">${circ(ink,inv).replace('<svg ','<svg width="168" height="168" ')}</div><span style="font:700 120px Onest;letter-spacing:-.03em;color:${ink}">noutgo_uz</span></div>`;
const jobs=[
 ['noutgo-uz-avatar-800.png',800,800,sq('#0E0E0E','#FFFFFF')],
 ['noutgo-uz-miniapp-logo.png',640,640,sq('#0E0E0E','#FFFFFF')],
 ['noutgo-uz-miniapp-logo-light.png',640,640,sq('#F6F5F2','#0E0E0E')],
 ['noutgo-uz-lockup-light.png',1200,400,lock('#F6F5F2','#0E0E0E','#FFFFFF')],
 ['noutgo-uz-lockup-dark.png',1200,400,lock('#0E0E0E','#F6F5F2','#0E0E0E')],
 ['noutgo-uz-apple-touch-180.png',180,180,sq('#0E0E0E','#FFFFFF')],
];
(async()=>{const b=await chromium.launch();
for(const [f,w,h,html] of jobs){const p=await b.newPage({viewport:{width:w,height:h},deviceScaleFactor:1});
 await p.setContent(`<html><head><style>${font}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden}</style></head><body>${html}</body></html>`);
 await p.evaluate(()=>document.fonts.ready);await p.waitForTimeout(200);await p.screenshot({path:__dirname+'/'+f});await p.close();}
await b.close();})();
