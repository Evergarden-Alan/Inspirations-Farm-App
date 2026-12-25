// Offline design check only. From repository root run: node docs/plan/inspirations-farm-v2/prototypes/b2-review.cjs
const {chromium}=require(process.cwd()+'/inspirations-farm-app/node_modules/playwright');
const {pathToFileURL}=require('node:url'), assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch();let count=0, flows=0;const errors=[];
 try {
 const p=await browser.newPage({offline:true});p.setDefaultTimeout(3500);
 p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
 const el=a=>p.locator(`[data-act="${a}"]`).last(), click=a=>el(a).click();
 const check=async(label)=>{const over=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);assert.ok(over<=1,`${label} +${over}px`);count++};
 const shot=async(name)=>{if(process.argv.includes('--screens'))await p.screenshot({path:__dirname+'/b2-'+name+'.png',fullPage:['study','light'].includes(name)})};
 for(const width of [320,360,390,430,768,1024,1440])for(const dark of [false,true]){
 await p.setViewportSize({width,height:width>800?960:844});await p.goto(pathToFileURL(__dirname+'/b2-research.html').href);await p.evaluate(()=>document.fonts.ready);if(dark)await p.click('#theme');
 const tag=`${width}-${dark?'dark':'light'}`;for(const s of ['failed','empty','partial','readonly','normal']){await p.selectOption('#scene',s);await check(tag+s);if(s==='readonly')assert.ok(await el('save:0').isDisabled());if(s==='empty')assert.equal(await p.locator('article').count(),0)}
 if(width===1440&&!dark)await shot('desktop');if(width===390&&!dark)await shot('mobile');
 await click('open:0');await check(tag+'study');await p.locator('summary').click();assert.match(await p.innerText('details'),/会议正式版/);await p.locator('summary').click();await click('step:2');await p.fill('#note','两组相差 18 个百分点，题目难度可能是混淆因素。');if(width===1440&&dark)await shot('study');await click('mode:light');await click('mode:deep');assert.match(await p.inputValue('#note'),/混淆/);await click('role:1');await p.keyboard.press('Escape');await click('preview');assert.match(await p.innerText('dialog'),/混淆因素/);await click('close');await click('link');await p.fill('#topic','怎么控制难度？');await click('confirm');await click('list');await click('resume:0');assert.match(await p.inputValue('#note'),/混淆/);await click('save:0');await click('step:5');await click('original');await click('finish');await click('open:0');assert.match(await p.innerText('main'),/本轮精读已结束/);await click('finish');await click('view:linked');assert.equal(await p.locator('article').count(),1);await click('view:all');
 await click('open:1');await check(tag+'light');assert.equal(await p.locator('textarea').count(),0);if(width===390&&!dark)await shot('light');await click('mode:deep');await click('step:5');assert.equal(await p.locator('[data-act="finish"]').count(),0);await click('original');assert.ok(await el('finish').isVisible());assert.match(await p.innerText('main'),/可用摘要/);await click('mode:light');await click('enough');assert.match(await el('open:1').innerText(),/再看/);
 await click('open:2');await check(tag+'title-only');assert.equal(await p.locator('[data-act="role:1"]').count(),0);await click('mode:deep');await p.fill('#note','只有标题');await click('list');await click('open:3');assert.equal(await p.locator('[data-act="mode:deep"]').count(),0);await click('list');
 await p.click('#settings');await check(tag+'settings');if(width===1024&&!dark)await shot('preferences');await click('add');await p.locator('.field input').last().fill('如何区分偏差和信号？');await p.locator('.mix').first().fill('99');await click('apply');assert.match(await p.innerText('#example'),/合计/);await p.locator('.mix').first().fill('60');await click('apply');assert.match(await p.innerText('main'),/偏差和信号/);flows++;
 }
 assert.deepEqual(errors,[]);console.log({count,flows,errors});
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
