'use strict';
process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100'; process.env.ZCRAFT_AI_KEY = 'sk-test'; process.env.ZCRAFT_AI_MODEL = 'deepseek-flash'; process.env.ZCRAFT_LANG = process.env.ZCRAFT_LANG || 'zh-CN';   // 开源版：AI 接口指向本机模拟大模型；界面语言固定中文（断言按中文写）
// 端到端（1.12.0）：报告导出 Word、AI 生成 Word + PDF（授权卡片 → 文件）、需求分步执行（计划卡片 → 逐步在新会话执行）、
// 上下文用量标签与自动 / 手动整理。只连本机模拟大模型 8100，全部是合成工程。
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const OUT = '/tmp/shots-1120';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'zcraft-ud-'));
app.setPath('userData', ud);
app.setPath('documents', path.join(ud, 'docs'));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ theme: 'light', onboarded: true }));
process.chdir(path.join(__dirname, '..', 'app'));
// 排队图片测试：服务器的识图接口指向模拟服务（测试结束恢复原值）
const { execSync } = require('child_process');
require('../app/src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`[e2e] ${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); };

app.whenReady().then(async () => {
  await sleep(1500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1360, 880);
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (n) => { await sleep(250); fs.writeFileSync(path.join(OUT, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const waitFor = async (e, ms = 15000) => { for (let i = 0; i < ms / 100; i++) { if (await js(e).catch(() => false)) return true; await sleep(100); } return false; };
  const idle = () => waitFor(`!Z.Chat.chat || !Z.Chat.live[Z.Chat.chat.id] || !Z.Chat.live[Z.Chat.chat.id].running`, 90000);
  const send = async (t) => { await js(`(() => { const ta = document.querySelector('[data-input]'); ta.value = ${JSON.stringify(t)}; ta.dispatchEvent(new Event('input')); document.querySelector('[data-send]').click(); })(); 1`); await sleep(800); };
  const lastAi = () => js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'assistant').pop(); return m ? (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join('') : ''; })()`);
  const allow = () => js(`(() => { const b = document.querySelector('.perm:not(.done) [data-allow]') || [...document.querySelectorAll('.perm:not(.done) button')].find((x) => /^允许|允许本次|同意|确认/.test(x.textContent.trim())); if (b) b.click(); return !!b; })()`);
  try {
    await waitFor(`!!Z.Chat && !!Z.Chat.el`);
    await sleep(800);
    const dir = path.join(ud, 'docproj');
    fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.c'), 'int main(void){ while(1){} }\n');
    execFileSync('python3', ['-c', `from PIL import Image; Image.new('RGB',(800,300),(30,120,200)).save(${JSON.stringify(path.join(dir, 'img', 'w.png'))})`]);
    const p = await js(`Z.call('projects:save', { name: '文档合成项目', path: ${JSON.stringify(dir)}, mcu: 'STM32F103C8T6', goal: '温控器' })`);
    await js(`Z.App.reloadProjects(); 1`);

    // 1. 报告导出 Word
    await js(`Z.App.go('tests'); 1`);
    await sleep(600);
    await js(`(() => { const b = document.querySelector('[data-tab="reports"]'); if (b) b.click(); })(); 1`);
    const hasBtn = await waitFor(`!!document.querySelector('[data-docx]')`, 8000);
    check('报告页有"导出 Word"按钮（与导出 PDF 并列）', hasBtn && (await js(`!!document.querySelector('[data-pdf]')`)));
    const rep = await js(`(async () => { const md = await Z.call('reports:generate', ${JSON.stringify(p.id)}, 'readme'); return Z.call('reports:docx', ${JSON.stringify(p.id)}, 'readme', md, { toProject: true, name: 'README' }); })()`);
    const rf = path.join(dir, 'docs', 'README.docx');
    let repOk = !!rep && fs.existsSync(rf);
    let repInfo = '';
    if (repOk) { repInfo = execFileSync('python3', ['-c', 'import docx,sys; d=docx.Document(sys.argv[1]); print(len(d.paragraphs), d.sections[0].header.paragraphs[0].text)', rf]).toString().trim(); repOk = /文档合成项目/.test(repInfo); }
    check('报告导出 Word：生成真实 .docx（python-docx 可打开，页眉是项目名和报告名）', repOk, repInfo);
    await shot('01-报告导出Word');

    // 2. AI 生成 Word + PDF
    await js(`Z.App.go('chat'); 1`);
    await sleep(400);
    await js(`Z.Chat.selectProject(${JSON.stringify(p.id)}, true); 1`);
    await sleep(600);
    await send('合成文档导出：帮我写一份使用说明书');
    const perm = await waitFor(`!!document.querySelector('.perm:not(.done)')`, 30000);
    const permText = perm ? await js(`document.querySelector('.perm:not(.done)').innerText.replace(/\\s+/g, ' ')`) : '';
    check('AI 生成文档前弹出授权卡片：写明格式、标题、保存位置、封面 / 目录', perm && /生成 Word \+ PDF 文档/.test(permText) && !/[{}]/.test(permText) && /docs\/温控器使用说明书/.test(permText) && /封面/.test(permText), permText.slice(0, 220));
    await shot('02-生成文档授权');
    if (perm) await allow();
    await idle();
    await sleep(400);
    const wd = path.join(dir, 'docs', '温控器使用说明书.docx'), pd = path.join(dir, 'docs', '温控器使用说明书.pdf');
    let dinfo = '';
    try { dinfo = execFileSync('python3', ['-c', 'import docx,sys; d=docx.Document(sys.argv[1]); print(len(d.tables), len(d.inline_shapes), d.sections[0].header.paragraphs[0].text)', wd]).toString().trim(); } catch (e) { dinfo = 'ERR ' + e.message; }
    check('Word 文件：表格、项目内图片、页眉都在', /^1 1 内部资料$/.test(dinfo), dinfo);
    const pdfBuf = fs.existsSync(pd) ? fs.readFileSync(pd) : Buffer.alloc(0);
    let pages = 0, ptext = '';
    try { pages = Number(execFileSync('pdfinfo', [pd]).toString().match(/Pages:\s+(\d+)/)[1]); ptext = execFileSync('pdftotext', ['-layout', pd, '-']).toString(); } catch { /* 没有 poppler */ }
    check('PDF 文件：真实 PDF，有封面和目录页（至少 3 页），正文和表格内容在', pdfBuf.slice(0, 5).toString() === '%PDF-' && pages >= 3 && /温控器使用说明书/.test(ptext) && /CH340/.test(ptext) && /目录/.test(ptext), `pages=${pages}`);
    const la = await lastAi();
    check('工具结果告诉 AI 两个文件的位置', /docs\/温控器使用说明书\.docx/.test(la) && /docs\/温控器使用说明书\.pdf/.test(la), la.slice(0, 200));
    await shot('03-文档已生成');

    // 3. 分步计划
    await js(`Z.Chat.newChat(); 1`);
    await sleep(600);
    await send('合成分步计划：做一个温湿度显示器，有 OLED、DHT11 和按键菜单');
    const planCard = await waitFor(`!!document.querySelector('.plan-ask:not(.done)')`, 30000);
    const planText = planCard ? await js(`document.querySelector('.plan-ask').innerText.replace(/\\s+/g, ' ')`) : '';
    check('AI 提出分步计划：卡片列出 3 个步骤、完成标准，可以选择执行或不拆分', planCard && /分 3 步/.test(planText) && /OLED 显示/.test(planText) && /完成标准：编译通过/.test(planText) && /不拆分/.test(planText), planText.slice(0, 200));
    await shot('04-分步计划卡片');
    // 去掉第 3 步，只执行前两步
    await js(`(() => { const cb = document.querySelector('.plan-ask [data-keep="2"]'); cb.checked = false; cb.dispatchEvent(new Event('change')); document.querySelector('.plan-ask [data-note]').value = '先用模拟数据'; document.querySelector('.plan-ask [data-run]').click(); })(); 1`);
    const chatId = await js(`Z.Chat.chat.id`);
    const planDone = await waitFor(`Z.call('chats:get', ${JSON.stringify(chatId)}).then((c) => c.plan && c.plan.status === 'done')`, 90000);
    await idle();
    await sleep(600);
    const pc = await js(`Z.call('chats:get', ${JSON.stringify(chatId)})`);
    const ais = pc.messages.filter((m) => m.role === 'assistant').map((m) => (m.blocks || []).filter((b) => b.type === 'text').map((b) => b.text).join(''));
    const users = pc.messages.filter((m) => m.role === 'user');
    check('确认后按顺序自动执行 2 步（去掉的第 3 步不执行），计划状态为完成', planDone && pc.plan.steps.length === 2 && pc.plan.steps.every((s) => s.status === 'done'), JSON.stringify(pc.plan && pc.plan.steps.map((s) => s.status)));
    check('每一步都在新的会话里进行，带着前面步骤的结果', /第 1 步「OLED 显示」完成.*\[新会话\]/.test(ais.join('\n')) && /第 2 步「DHT11 采集」完成.*\[新会话\].*\[有前面步骤\]/.test(ais.join('\n')), ais.slice(-2).join(' / ').slice(0, 300));
    check('步骤消息在对话里标明"分步 N/M"，并显示"在新的会话中进行"的分隔说明', users.some((u) => /^【分步 1\/2】OLED 显示/.test(u.text) && u.contextReset === 'plan') && users.some((u) => /^【分步 2\/2】DHT11 采集/.test(u.text)), users.map((u) => u.text.slice(0, 20) + ':' + (u.contextReset || '')).join(' | '));
    check('步骤结果记录在计划里（供后面的步骤和以后查看）', /第 1 步/.test(pc.plan.steps[0].result || '') && pc.plan.note === '先用模拟数据');
    await js(`Z.Chat.select ? Z.Chat.select(${JSON.stringify(chatId)}) : 1`).catch(() => 1);
    await sleep(500);
    check('界面显示分隔说明', await js(`[...document.querySelectorAll('.ctx-reset')].some((e) => /分步任务/.test(e.textContent))`));
    await shot('05-分步执行完成');

    // 4. 上下文用量与整理
    await js(`Z.Chat.newChat(); 1`);
    await sleep(600);
    await send('合成长上下文');
    await idle();
    await sleep(400);
    const pill1 = await js(`(document.querySelector('[data-ctx]') || {}).textContent || ''`);
    check('上下文偏长：标题栏显示用量和"建议整理"', /上下文 12 万 · 建议整理/.test(pill1), pill1);
    await shot('06-上下文偏长');
    await send('合成超长上下文');
    await idle();
    await sleep(400);
    const pill2 = await js(`(document.querySelector('[data-ctx]') || {}).className + ' ' + (document.querySelector('[data-ctx]') || {}).textContent`);
    check('上下文过长：标签变红，提示下一轮自动整理', /ctx-hard/.test(pill2) && /将自动整理/.test(pill2), pill2);
    await send('上下文检查');
    await idle();
    await sleep(400);
    const la2 = await lastAi();
    check('下一条消息自动在新会话继续，并带上对话节选', /已自动整理/.test(la2) && /（新会话）/.test(la2), la2);
    check('对话里显示"已自动整理上下文"的分隔说明', await js(`[...document.querySelectorAll('.ctx-reset')].some((e) => /自动整理上下文/.test(e.textContent))`));
    // 手动整理：点标签 → 确认 → 下一条在新会话
    await js(`document.querySelector('[data-ctx]').click(); 1`);
    const dlg = await waitFor(`!!document.querySelector('.modal [data-ok]')`, 5000);
    if (dlg) await js(`document.querySelector('.modal [data-ok]').click(); 1`);
    await sleep(500);
    const pill3 = await js(`(document.querySelector('[data-ctx]') || {}).textContent || ''`);
    check('手动整理：点上下文标签确认后，标签显示"下一条将整理上下文"', dlg && /下一条将整理上下文/.test(pill3), pill3);
    await send('上下文检查');
    await idle();
    await sleep(400);
    const la3 = await lastAi();
    check('手动整理后下一条在新会话继续', /已按要求整理/.test(la3) && /（新会话）/.test(la3), la3);
    await send('上下文检查');
    await idle();
    const la4 = await lastAi();
    check('整理只作用一次：再下一条继续沿用新会话', /未整理/.test(la4) && /（旧会话）/.test(la4), la4);
    await shot('07-上下文整理');

    // 5. 拖放图片：拖到消息区域（不只是输入框）也能添加；拖入时有提示层；非图片文件给出说明；无类型但扩展名是图片的也接收
    const dropRes = await js(`(async () => {
      const mk = (name, type, bytes) => new File([bytes], name, { type });
      const c = document.createElement('canvas'); c.width = 40; c.height = 30; c.getContext('2d').fillRect(0, 0, 40, 30);
      const pngBytes = await new Promise((r) => c.toBlob((b) => b.arrayBuffer().then(r), 'image/png'));
      const fire = (el, type, files) => { const dt = new DataTransfer(); for (const f of files) dt.items.add(f); el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); };
      const msgs = document.querySelector('[data-msgs]');
      fire(msgs, 'dragenter', [mk('a.png', 'image/png', pngBytes)]);
      const maskShown = !document.querySelector('[data-dropmask]').classList.contains('hidden');
      fire(msgs, 'drop', [mk('a.png', 'image/png', pngBytes), mk('b.PNG', '', pngBytes), mk('readme.txt', 'text/plain', 'x')]);
      await new Promise((r) => setTimeout(r, 600));
      const n1 = document.querySelectorAll('[data-att] .attach').length;
      const maskHidden = document.querySelector('[data-dropmask]').classList.contains('hidden');
      const toast1 = [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
      fire(document.querySelector('[data-input]'), 'drop', [mk('c.jpg', 'image/jpeg', pngBytes)]);
      await new Promise((r) => setTimeout(r, 600));
      const n2 = document.querySelectorAll('[data-att] .attach').length;
      fire(msgs, 'drop', [mk('only.pdf', 'application/pdf', 'x')]);
      await new Promise((r) => setTimeout(r, 300));
      const toast2 = [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
      return { maskShown, maskHidden, n1, n2, toast1, toast2 };
    })()`);
    check('拖放图片：拖进消息区域时显示"松开鼠标，添加图片"提示层，松开后消失', dropRes.maskShown && dropRes.maskHidden, JSON.stringify(dropRes).slice(0, 200));
    // 1.21.0 起非图片文件也能上传（交给附件处理）；测试里拖入的是内存文件、没有本机路径，所以提示"没有读到文件路径"
    check('拖放到消息区域：添加 2 张图片（含没有类型、扩展名是 .PNG 的文件），非图片文件交给附件处理', dropRes.n1 === 2 && /没有读到文件路径/.test(dropRes.toast1), dropRes.n1 + ' ' + dropRes.toast1.slice(0, 120));
    check('拖放到输入框：同一次拖放只添加一张（不重复）', dropRes.n2 === 3, String(dropRes.n2));
    check('只拖入非图片文件：交给附件处理（内存文件没有路径时说明原因）', /没有读到文件路径/.test(dropRes.toast2), dropRes.toast2.slice(-120));
    await shot('08-拖放图片');

    // 6. 排队消息带图片：任务运行中（等待授权）发送带图片的消息 → 排队并显示缩略图 → 前一个任务结束后连同图片发送并识图
    await js(`(() => { Z.Chat.attachments = []; Z.Chat.renderAttachments(); })(); 1`);
    await send('慢任务');
    const waitPerm = await waitFor(`!!document.querySelector('.perm:not(.done)')`, 30000);
    await js(`(async () => { const c = document.createElement('canvas'); c.width = 60; c.height = 40; c.getContext('2d').fillRect(0, 0, 60, 40); const b = await new Promise((r) => c.toBlob(r, 'image/png')); await Z.Chat.addImages([new File([b], 'q.png', { type: 'image/png' })]); })()`);
    await sleep(300);
    // 1.31.0：运行中发送带图片的消息 → 和 Claude 一样直接送进当前任务（图片直接交给模型），气泡里显示图片
    await send('任务中带图：请看这张接线图');
    const steered = await waitFor(`!!document.querySelector('[data-live] .steer-msg .imgs img')`, 8000);
    check('运行中发送带图片的消息：直接送进当前任务，气泡里显示图片（不再排队）', waitPerm && steered, `perm=${waitPerm} steered=${steered}`);
    // 当前任务收尾时才会排队：排队的带图消息仍然连同图片保存，执行时一起发送
    await js(`(async () => { const c = document.createElement('canvas'); c.width = 60; c.height = 40; c.getContext('2d').fillRect(0, 0, 60, 40); const b = await new Promise((r) => c.toBlob(r, 'image/png')); await Z.Chat.addImages([new File([b], 'q2.png', { type: 'image/png' })]); })()`);
    await sleep(300);
    await js(`(async () => { const imgs = Z.Chat.attachments.map((a) => ({ dataUrl: a.dataUrl, thumb: a.thumb })); Z.Chat.attachments = []; Z.Chat.renderAttachments(); return Z.call('engine:submit', Z.Chat.chat.id, { id: 'in_qimg', text: '排队带图：请看这张接线图', images: imgs, mode: 'queue' }); })()`);
    const queued = await waitFor(`!!document.querySelector('.queue-item .qimgs img')`, 8000);
    const guideBtn = await js(`!!document.querySelector('.queue-item [data-qguide]')`);
    check('排队的带图片消息：排队条目显示图片缩略图（没有"引导"按钮）', queued && !guideBtn, `queued=${queued} guide=${guideBtn}`);
    const visBefore = fs.readFileSync('/tmp/mock-llm.log', 'utf8').split('\n').filter((l) => /"vision":true/.test(l)).length;
    const logN0 = fs.readFileSync('/tmp/mock-llm.log', 'utf8').split('\n').length;
    await js(`(() => { const b = [...document.querySelectorAll('.perm:not(.done) button')].find((x) => /拒绝/.test(x.textContent)); if (b) b.click(); })(); 1`);
    const ranQueued = await waitFor(`Z.Chat.chat && Z.Chat.chat.messages.some((m) => m.role === 'user' && /排队带图/.test(m.text || '') && (m.images || []).length === 1)`, 60000);
    await idle();
    await sleep(500);
    const um = await js(`(() => { const m = Z.Chat.chat.messages.filter((x) => x.role === 'user' && /排队带图/.test(x.text || '')).pop(); return m ? { images: (m.images || []).length, vision: !!m.visionDone } : null; })()`);
    const visAfter = fs.readFileSync('/tmp/mock-llm.log', 'utf8').split('\n').filter((l) => /"vision":true/.test(l)).length;
    const sawImg = fs.readFileSync('/tmp/mock-llm.log', 'utf8').split('\n').slice(logN0).some((l) => /"imgs":[1-9]/.test(l));
    check('前一个任务结束后，排队消息连同图片一起发送（图片直接交给模型，不再经过服务器识图）', ranQueued && um && um.images === 1 && sawImg && visAfter === visBefore, JSON.stringify(um) + ` vision ${visBefore}→${visAfter} sawImg=${sawImg}`);
    const leftover = fs.existsSync(path.join(ud, 'inputs', 'images')) ? fs.readdirSync(path.join(ud, 'inputs', 'images')).filter((f) => f.endsWith('.json')) : [];
    check('发送后排队图片的临时文件已删除', leftover.length === 0, leftover.join(','));
    await shot('09-排队带图片');

    // 7. 把对话移动到项目：普通对话 → 菜单"移动到项目…" → 选项目 → 下一条在新会话继续并说明来自哪里、使用新项目的上下文
    await js(`Z.Chat.selectProject(null); 1`);
    await sleep(600);
    await js(`Z.Chat.newChat(); 1`);
    await sleep(500);
    await send('移动检查');
    await idle();
    await sleep(300);
    const before = await lastAi();
    const mcid = await js(`Z.Chat.chat.id`);
    const mc = await js(`Z.call('chats:get', ${JSON.stringify(mcid)})`);
    check('移动前：普通对话没有项目上下文', mc.projectId == null && /\[无项目上下文\]/.test(before), before);
    await js(`(() => { const it = [...document.querySelectorAll('.chat-item')].find((x) => x.classList.contains('on')); it.querySelector('[data-more]').click(); })(); 1`);
    await sleep(300);
    const hasMenu = await js(`[...document.querySelectorAll('.menu button, .menu .item, [role=menuitem]')].some((b) => /移动到项目/.test(b.textContent))`);
    await js(`(() => { const b = [...document.querySelectorAll('.menu button, .menu .item, [role=menuitem]')].find((x) => /移动到项目/.test(x.textContent)); if (b) b.click(); })(); 1`);
    const mdlg = await waitFor(`!!document.querySelector('.move-list')`, 5000);
    const opts = mdlg ? await js(`[...document.querySelectorAll('.move-opt')].map((o) => o.innerText.replace(/\s+/g, ' '))`) : [];
    check('对话菜单有"移动到项目…"，弹窗列出"新建项目并移入"（1.20.0）、"不属于任何项目"（当前）和各个项目', hasMenu && mdlg && /新建项目并移入/.test(opts[0] || '') && opts.some((o) => /不属于任何项目.*当前/.test(o)) && opts.some((o) => /文档合成项目/.test(o)), opts.join(' | ').slice(0, 200));
    await shot('10-移动到项目');
    await js(`(() => { const o = [...document.querySelectorAll('.move-opt')].find((x) => /文档合成项目/.test(x.innerText)); o.querySelector('input').click(); document.querySelector('.modal [data-ok]').click(); })(); 1`);
    await sleep(800);
    const mc2 = await js(`Z.call('chats:get', ${JSON.stringify(mcid)})`);
    const listOk = await js(`Z.Chat.projectId == null || Z.Chat.projectId === ${JSON.stringify(p.id)}`);
    check('移动后：对话属于目标项目，消息记录完整保留', mc2.projectId === p.id && mc2.messages.length === mc.messages.length && listOk, `${mc2.projectId} ${mc2.messages.length}/${mc.messages.length}`);
    await js(`Z.Chat.open(${JSON.stringify(mcid)}); 1`);
    await sleep(500);
    await send('移动检查');
    await idle();
    await sleep(300);
    const after = await lastAi();
    check('移动后下一条：在新会话继续，告诉 AI 从哪里移来，并使用新项目的上下文', /从（不属于任何项目）移到文档合成项目/.test(after) && /（新会话）/.test(after) && /\[有项目上下文\]/.test(after), after);
    check('对话里显示"已移动到新的项目"的分隔说明', await js(`[...document.querySelectorAll('.ctx-reset')].some((e) => /移动到新的项目/.test(e.textContent))`));
    // 运行中不能移动
    await send('慢任务');
    await waitFor(`!!document.querySelector('.perm:not(.done)')`, 30000);
    const busy = await js(`Z.call('chats:move', ${JSON.stringify(mcid)}, null).then(() => 'moved', (e) => e.message)`);
    check('正在执行任务时不能移动，并说明原因', /正在执行任务/.test(busy), busy);
    await js(`(() => { const b = [...document.querySelectorAll('.perm:not(.done) button')].find((x) => /拒绝/.test(x.textContent)); if (b) b.click(); })(); 1`);
    await idle();
  } catch (e) {
    check('运行异常', false, e.stack);
  }
  const pass = results.filter((x) => x.ok).length;
  console.log(`[e2e] 结果 ${pass}/${results.length}`);
  app.exit(pass === results.length ? 0 : 1);
});
