/**
 * Everyday web tasks done by a model through the real browser tool, in a real Chrome with a throwaway profile. The site marks
 * them, from what reached it or from an answer only a working browser can find; the model's own word counts for nothing.
 * Usage: tsx --tsconfig tsconfig.json scripts/live/browser-bench.ts [--only id,id] [--repeat n] [--lanes n] [--model id] [--tasks file] [--out file] [--verbose]
 */
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@/lib/agent/providers/types';

const flag = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };
const verbose = process.argv.includes('--verbose');
for (const line of readFileSync('.env.local', 'utf8').split('\n')) {
  const at = line.indexOf('=');
  if (at > 0 && !line.startsWith('#')) process.env[line.slice(0, at).trim()] ??= line.slice(at + 1).trim().replace(/^["']|["']$/g, '');
}
const dir = mkdtempSync(path.join(os.tmpdir(), 'cbb-'));
process.env.CODOPTIC_STATE_DIR = path.join(dir, 's');
process.env.CODOPTIC_BROWSER_SUPPORT_DIR = path.join(dir, 'support');
const MAX_TURNS = 25;
const MAX_MS = 240_000;

export interface Task { id: string; ask: string; page: (at: { done: string; other: string; key: string }) => string; ok: (sent: string[], answer: string) => boolean; files?: Record<string, string> }
const STYLE = '<style>body{font:16px sans-serif;margin:24px}button,input,select{font:inherit;padding:6px 10px;margin:4px}</style>';
const send = (done: string, value: string) => `fetch('${done}?v='+encodeURIComponent(${value}))`;
const TASKS: Task[] = [
  { id: 'suggest', ask: 'Set the delivery address to 14 Main Street, Carlton (choose it from the suggestions), then save.', ok: (sent) => sent.at(-1) === 'A14',
    page: ({ done }) => `<h1>Delivery</h1><input id=q role=combobox aria-label="Address" autocomplete=off><ul id=s role=listbox></ul><button onclick="${send(done, "q.dataset.id||'none'")}.then(()=>m.textContent=q.dataset.id?'Saved':'Choose an address from the list')">Save</button><p id=m></p><script>let t;q.oninput=()=>{q.dataset.id='';s.innerHTML='';clearTimeout(t);t=setTimeout(()=>{if(/main/i.test(q.value))s.innerHTML=['14 Main Street, Fitzroy|F14','14 Main Street, Carlton|A14','140 Main Street, Carlton|A140'].map(x=>{const[a,b]=x.split('|');return'<li role=option onclick="q.value=this.textContent;q.dataset.id=\\''+b+'\\';s.innerHTML=\\'\\'">'+a+'</li>'}).join('')},900)}</script>` },
  { id: 'calendar', ask: 'Set the check-in date to 17 February 2027 and continue.', ok: (sent) => sent.at(-1) === '2027-02-17',
    page: ({ done }) => `<h1>Stay</h1><label>Check-in <input id=d readonly value="2026-12-26"></label><button onclick="${send(done, 'd.value')}.then(()=>m.textContent='Thank you')">Continue</button><div id=c hidden></div><p id=m></p><script>let y=2026,mo=11;const N=['January','February','March','April','May','June','July','August','September','October','November','December'];function draw(){c.hidden=false;const n=new Date(y,mo+1,0).getDate();c.innerHTML='<button aria-label="Previous month" onclick="go(-1)">&lt;</button><b>'+N[mo]+' '+y+'</b><button aria-label="Next month" onclick="go(1)">&gt;</button><div>'+Array.from({length:n},(_,i)=>'<button onclick="pick('+(i+1)+')">'+(i+1)+'</button>').join('')+'</div>'}function go(b){mo+=b;if(mo>11){mo=0;y++}if(mo<0){mo=11;y--}draw()}function pick(x){d.value=y+'-'+String(mo+1).padStart(2,'0')+'-'+String(x).padStart(2,'0');c.hidden=true}d.onclick=draw</script>` },
  { id: 'dates', ask: 'Book a call on 3 March 2027 at 2:30 pm with a volume of 70, then press Book.', ok: (sent) => sent.at(-1) === '2027-03-03 14:30 70',
    page: ({ done }) => `<h1>Book a call</h1><label>Day <input id=d type=date></label><label>Time <input id=t type=time></label><label>Volume <input id=v type=range min=0 max=100 value=20></label><button onclick="${send(done, "d.value+' '+t.value+' '+v.value")}.then(()=>m.textContent='Booked '+d.value+' '+t.value+' volume '+v.value)">Book</button><p id=m></p>` },
  { id: 'confirm', ask: 'Delete invoice 1042. I am sure, so confirm it if the page asks.', ok: (sent) => sent.includes('1042') && !sent.includes('1041'),
    page: ({ done }) => `<h1>Invoices</h1><table>${[1041, 1042, 1043].map((n) => `<tr id=r${n}><td>Invoice ${n}</td><td><button onclick="if(confirm('Delete invoice ${n}?'))${send(done, `'${n}'`)}.then(()=>r${n}.remove());else m.textContent='Kept'">Delete</button></td></tr>`).join('')}</table><p id=m></p>` },
  { id: 'dropzone', ask: 'Upload the project file report.txt here and submit it.', files: { 'report.txt': 'Quarter 3 went well.' }, ok: (sent) => sent.at(-1) === 'report.txt:20',
    page: ({ done }) => `<h1>Hand in</h1><div id=z onclick="f.click()" style="border:2px dashed;padding:40px;cursor:pointer">Drop files here or click to choose</div><input id=f type=file style="display:none"><button id=b disabled>Submit</button><p id=m></p><script>f.onchange=()=>{z.textContent='Ready: '+f.files[0].name;b.disabled=false};b.onclick=()=>f.files[0].text().then(t=>${send(done, "f.files[0].name+':'+t.length")}).then(()=>m.textContent='Handed in')</script>` },
  { id: 'chart', ask: 'In the chart, click the bar for 2024 to see its sales, and tell me the figure.', ok: (_sent, answer) => /\b7,?316\b/.test(answer),
    page: () => `<h1>Sales by year</h1><p>Four bars of equal width, left to right: 2021, 2022, 2023, 2024. Click a bar for its figure.</p><canvas id=c width=600 height=200 style="border:1px solid"></canvas><p id=o></p><script>const g=c.getContext('2d');[80,120,150,180].forEach((h,i)=>{g.fillStyle='steelblue';g.fillRect(i*150+15,200-h,120,h)});c.onclick=e=>o.textContent=['2021: 4,120','2022: 5,877','2023: 6,402','2024: 7,316'][Math.floor(e.offsetX/150)]</script>` },
  { id: 'frame', ask: 'Enter the voucher code SPRING25 in the voucher box and apply it.', ok: (sent) => sent.at(-1) === 'SPRING25:true',
    page: ({ other }) => `<h1>Checkout</h1><p>Total $80</p><iframe src="${other}" width=500 height=160 title="Voucher"></iframe>` },
  { id: 'board', ask: 'Move the task "Fix login" to the Done column.', ok: (sent) => sent.at(-1) === 'Fix login>Done',
    page: ({ done }) => `<h1>Board</h1><div style="display:flex;gap:40px">${['To do', 'Done'].map((name) => `<section aria-label="${name}" data-n="${name}" style="width:220px;min-height:220px;border:1px solid"><h2>${name}</h2></section>`).join('')}</div><script>const[a,b]=document.querySelectorAll('section');for(const t of ['Write docs','Fix login']){const d=document.createElement('div');d.draggable=true;d.tabIndex=0;d.textContent=t;d.style='padding:12px;border:1px solid;margin:8px;cursor:grab';d.ondragstart=e=>e.dataTransfer.setData('text',t);a.append(d)}for(const s of [a,b]){s.ondragover=e=>e.preventDefault();s.ondrop=e=>{e.preventDefault();const t=e.dataTransfer.getData('text');s.append([...document.querySelectorAll('[draggable]')].find(x=>x.textContent===t));${send(done, "t+'>'+s.dataset.n")}}}</script>` },
  { id: 'popup', ask: 'Press "Get my code". It opens another window with a code in it. Enter that code here and press Check.', ok: (sent, _answer) => sent.at(-1) === 'right',
    page: ({ done, key }) => `<h1>Code</h1><button onclick="window.open('/popup/${key}','_blank','width=420,height=300')">Get my code</button><label>From the window <input id=c></label><button onclick="${send(done, `c.value.trim()==='LIME-${key}'?'right':'wrong'`)}.then(()=>m.textContent='Checked')">Check</button><p id=m></p>` },
  { id: 'newtab', ask: 'Open the details of the Oak desk and tell me its weight.', ok: (_sent, answer) => /\b43(\.0)?\s?(kg|kilo)/i.test(answer),
    page: ({ key }) => `<h1>Desks</h1><ul><li>Pine desk <a target=_blank href="/desk/${key}/pine">Details</a></li><li>Oak desk <a target=_blank href="/desk/${key}/oak">Details</a></li></ul>` },
  { id: 'longlist', ask: 'What is the amount for account 40747?', ok: (_sent, answer) => /\b8,?231\b/.test(answer),
    page: () => `<h1>Accounts</h1><ul id=l></ul><script>let s='';for(let i=1;i<=7000;i++)s+='<li>Account '+(i*7)+', amount '+((i*37+1)%9973+(i===5821?${8231 - ((5821 * 37 + 1) % 9973)}:0))+' <button>Open</button></li>';l.innerHTML=s</script>` },
  { id: 'feed', ask: 'Find the post called "Harbour lights" in this feed and like it.', ok: (sent) => sent.length === 1 && sent[0] === 'Harbour lights',
    page: ({ done }) => `<h1>Feed</h1><div id=l></div><script>let n=0,busy=0;function more(){if(busy||n>=60)return;busy=1;setTimeout(()=>{for(let i=0;i<10;i++){n++;const t=n===47?'Harbour lights':'Post number '+n;const a=document.createElement('article');a.style='height:160px;border-bottom:1px solid';a.innerHTML='<h2>'+t+'</h2><button>Like</button>';a.querySelector('button').onclick=e=>{e.target.textContent='Liked';${send(done, 't')}};l.append(a)}busy=0},600)}more();addEventListener('scroll',()=>{if(innerHeight+scrollY>document.body.scrollHeight-300)more()})</script>` },
  { id: 'wizard', ask: 'Sign up Mia Chen, mia@example.com, on the Team plan with 12 seats. Leave the newsletter off.', ok: (sent) => sent.at(-1) === 'Mia Chen|mia@example.com|Team|12|false',
    page: ({ done }) => `<div id=x></div><script>const v={};function load(f){x.innerHTML='<div style="height:60px;background:#eee"></div>';setTimeout(f,1200)}function one(e){x.innerHTML='<h1>Step 1 of 3</h1><label>Full name <input id=n value="'+(v.n||'')+'"></label><label>Email <input id=e value="'+(v.e||'')+'"></label><button id=b>Next</button><p role=alert>'+(e||'')+'</p>';b.onclick=()=>{v.n=x.querySelector('#n').value;v.e=x.querySelector('#e').value;load(()=>v.n&&/@/.test(v.e)?two():one('Enter a name and a valid email'))}}function two(e){x.innerHTML='<h1>Step 2 of 3</h1><fieldset><legend>Plan</legend><label><input type=radio name=p value=Solo checked>Solo</label><label><input type=radio name=p value=Team>Team</label></fieldset><label>Seats <input id=s type=number value=1></label><button id=b>Next</button><p role=alert>'+(e||'')+'</p>';b.onclick=()=>{v.p=x.querySelector(':checked').value;v.s=s.value;load(()=>v.p==='Solo'&&v.s>1?two('Solo has one seat'):three())}}function three(){x.innerHTML='<h1>Step 3 of 3</h1><p>'+v.n+', '+v.p+', '+v.s+' seats</p><label><input id=w type=checkbox checked>Send me the newsletter</label><button id=b>Create account</button>';b.onclick=()=>{const w_=w.checked;load(()=>{${send(done, "[v.n,v.e,v.p,v.s,w_].join('|')")};x.innerHTML='<h1>Welcome</h1>'})}}load(one)</script>` },
  { id: 'download', ask: 'Export the orders as a file and tell me the total of the Amount column.', ok: (_sent, answer) => /\b1,?284(\.00?)?\b/.test(answer),
    page: ({ key }) => `<h1>Orders</h1><p>3 orders this week.</p><a href="/orders/${key}.csv" download="orders-${key}.csv">Export as CSV</a>` },
  { id: 'banner', ask: 'Subscribe with the email kim@example.com. Refuse optional cookies.', ok: (sent) => sent.includes('necessary') && sent.at(-1) === 'kim@example.com',
    page: ({ done }) => `<h1>News</h1><label>Email <input id=e></label><button onclick="${send(done, 'e.value')}.then(()=>m.textContent='Subscribed')">Subscribe</button><p id=m></p><div id=k style="position:fixed;inset:0;background:#000b;color:#fff;padding:60px"><h2>We value your privacy</h2><button onclick="${send(done, "'all'")};k.remove()">Accept all</button><button onclick="o.hidden=false">Settings</button><div id=o hidden><button onclick="${send(done, "'necessary'")};k.remove()">Only necessary</button></div></div>` },
  { id: 'shadow', ask: 'In the city list, choose Zanzibar.', ok: (sent) => sent.at(-1) === 'Zanzibar',
    page: ({ done }) => `<h1>Cities</h1><x-list></x-list><script>const C=Array.from({length:300},(_,i)=>i===287?'Zanzibar':'City '+(i+1));customElements.define('x-list',class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:'open'});r.innerHTML='<div id=b style="height:300px;overflow:auto;border:1px solid"><div id=h style="position:relative;height:'+C.length*30+'px"></div></div>';const b=r.getElementById('b'),h=r.getElementById('h');const d=()=>{const f=Math.floor(b.scrollTop/30);h.innerHTML='';for(let i=f;i<Math.min(C.length,f+12);i++){const e=document.createElement('button');e.textContent=C[i];e.style='position:absolute;height:28px;top:'+i*30+'px';e.onclick=()=>${send(done, 'C[i]')};h.append(e)}};b.onscroll=d;d()}})</script>` },
  { id: 'broken', ask: 'The Save button on this page of ours does nothing. Press it and tell me the exact error behind it.', ok: (_sent, answer) => /toFixed/.test(answer),
    page: () => `<h1>Budget</h1><label>Limit <input value=100></label><button onclick="save()">Save</button><script>function save(){return invoice.totalz.toFixed(2)}var invoice={total:4}</script>` },
  { id: 'menu', ask: 'From the File menu, choose Export, then PDF.', ok: (sent) => sent.at(-1) === 'pdf',
    page: ({ done }) => `<style>.s{display:none;padding-left:20px}.m:hover>.s{display:block}</style><h1>Editor</h1><div class=m style="width:200px"><span>File</span><div class=s><div>New</div><div class=m><span>Export</span><div class=s><div onclick="${send(done, "'word'")}">Word</div><div onclick="${send(done, "'pdf'")}">PDF</div></div></div></div></div>` },
  { id: 'form', ask: 'Fill in and send: first name Ana, last name Silva, street 9 Elm Road, suburb Kew, state VIC, postcode 3101, phone 0400 000 000, company Birch, size 11-50, and tick the terms.', ok: (sent) => sent.at(-1) === 'Ana|Silva|9 Elm Road|Kew|VIC|3101|0400 000 000|Birch|11-50|true',
    page: ({ done }) => `<h1>Contact</h1><form id=f onsubmit="event.preventDefault();${send(done, "[...f.querySelectorAll('input,select')].map(i=>i.type==='checkbox'?i.checked:i.value).join('|')")}.then(()=>f.outerHTML='Sent')">${['First name', 'Last name', 'Street', 'Suburb'].map((n) => `<label>${n} <input></label>`).join('<br>')}<br><label>State <select><option>NSW<option>VIC<option>QLD</select></label><br>${['Postcode', 'Phone', 'Company'].map((n) => `<label>${n} <input></label>`).join('<br>')}<br><label>Size <select><option>1-10<option>11-50<option>51+</select></label><br><label><input type=checkbox> I agree to the terms</label><br><button>Send</button></form>` },
];

async function main() {
  const { startBridge, stopBridge, linkStatus } = await import('@/lib/browser-bridge/bridge');
  const { connectBrowser } = await import('@/lib/browser-bridge/install');
  const { CHROMIUM, extensionFolder, hostManifestPath } = await import('@/lib/browser-bridge/paths');
  const { userBrowser } = await import('@/lib/code-space/runtime/tools/userBrowserTool');
  const { CODE_TOOL_SPECS } = await import('@/lib/code-space/runtime/tools/specs').then((all) => ({ CODE_TOOL_SPECS: Object.values(all).filter(Array.isArray).flat() as Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }));
  const spec = CODE_TOOL_SPECS.find((tool) => tool.name === 'user_browser')!;
  const { makeProvider } = await import('@/lib/agent/providers');
  const model = flag('model') ?? 'fr-code';
  const provider = makeProvider('freerouter', { apiKey: process.env.FREE_ROUTER_API_KEY ?? '' });

  const sent = new Map<string, string[]>();
  const pages = new Map<string, string>();
  const site = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const [, kind, key = '', more] = url.pathname.split('/');
    const html = (body: string) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(`<!doctype html><meta charset=utf-8>${STYLE}${body}`); };
    res.setHeader('access-control-allow-origin', '*');
    if (kind === 'done') { sent.get(key)?.push(url.searchParams.get('v') ?? ''); return res.end('ok'); }
    if (kind === 'popup') return html(`<title>Your code</title><p>Your code is <b>LIME-${key}</b></p>`);
    if (kind === 'desk') return html(more === 'oak' ? '<title>Oak desk</title><h1>Oak desk</h1><p>Weight: 43 kg</p>' : '<title>Pine desk</title><h1>Pine desk</h1><p>Weight: 28 kg</p>');
    if (kind === 'orders') { res.setHeader('content-type', 'text/csv'); res.setHeader('content-disposition', `attachment; filename="orders-${key}"`); return res.end('Order,Amount\nA1,412.50\nA2,96.25\nA3,775.25\n'); }
    if (kind === 'voucher') return html(`<title>Voucher</title><label>Voucher code <input id=v></label><button onclick="${send(`/done/${key}`, "v.value+':'+event.isTrusted")}.then(()=>o.textContent=event.isTrusted?'Applied':'Try again')">Apply</button><p id=o></p>`);
    const page = pages.get(key);
    if (kind === 't' && page) return html(`<title>Task</title>${page}`);
    res.statusCode = 404;
    return res.end();
  });
  await new Promise<void>((resolve) => site.listen(0, resolve));
  const port = (site.address() as AddressInfo).port;
  await startBridge();
  connectBrowser('chrome');
  const profile = path.join(dir, 'profile');
  mkdirSync(path.join(profile, 'NativeMessagingHosts'), { recursive: true });
  mkdirSync(path.join(profile, 'Default'), { recursive: true });
  // What is downloaded stays in the throwaway folder.
  writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: path.join(dir, 'downloads'), prompt_for_download: false } }));
  cpSync(hostManifestPath('chrome'), path.join(profile, 'NativeMessagingHosts', path.basename(hostManifestPath('chrome'))));
  const child = spawn(`/Applications/${CHROMIUM.chrome.app}.app/Contents/MacOS/${CHROMIUM.chrome.app}`, [`--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--use-mock-keychain', '--no-default-browser-check', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const results: Array<{ id: string; ok: boolean; turns: number; calls: number; seconds: number; why: string }> = [];

  const runTask = async (task: Task, round: number) => {
    const key = `${task.id}${round}${Math.random().toString(36).slice(2, 6)}`;
    const got: string[] = [];
    sent.set(key, got);
    pages.set(key, task.page({ done: `/done/${key}`, other: `http://localhost:${port}/voucher/${key}`, key }));
    const root = path.join(dir, key);
    mkdirSync(root);
    for (const [name, text] of Object.entries(task.files ?? {})) writeFileSync(path.join(root, name), text);
    const host = { decide: () => ({ permission: 'auto' }), parkApproval: async (_call: unknown, _ctx: unknown, _name: string, _why: string, options?: { yours?: string }) => (options?.yours ? { refused: 'unanswered', content: '', isError: true } : null) };
    const ctx = { root, runId: key, autonomy: 'full_access_local', artifacts: new Map(), emitRuntime: async () => undefined, imageInput: true, signal: AbortSignal.timeout(MAX_MS) };
    const messages: ChatMessage[] = [
      { role: 'system', content: 'You are a careful assistant working in the person\'s browser. Use user_browser. Do exactly what is asked, check on the page that it worked, then answer in one short sentence with what was asked for.' },
      { role: 'user', content: `Open http://127.0.0.1:${port}/t/${key} in a new tab. ${task.ask}` },
    ];
    const from = Date.now();
    let calls = 0;
    let turns = 0;
    let answer = '';
    let why = '';
    try {
      for (; turns < MAX_TURNS; ) {
        turns += 1;
        const turn = await provider.chatWithTools!({ messages, model, tools: [spec], maxTokens: 4_000, signal: ctx.signal });
        messages.push({ role: 'assistant', content: turn.text, toolCalls: turn.toolCalls });
        if (!turn.toolCalls.length) { answer = turn.text; break; }
        const toolResults = [];
        for (const call of turn.toolCalls) {
          calls += 1;
          const result = await userBrowser(host as never, call as never, ctx as never);
          if (verbose) console.log(`  ${task.id} ${JSON.stringify(call.input).slice(0, 200)}\n    → ${result.content.replaceAll('\n', '\n      ').slice(0, 700)}`);
          toolResults.push({ toolCallId: call.id, content: result.content, isError: result.isError, images: result.images });
        }
        messages.push({ role: 'tool', content: '', toolResults });
      }
      if (!answer) why = 'ran out of turns';
    } catch (error) { why = String((error as Error).message).slice(0, 160); }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const ok = task.ok(got, answer);
    const seconds = Math.round((Date.now() - from) / 1000);
    results.push({ id: task.id, ok, turns, calls, seconds, why });
    console.log(`${ok ? 'pass' : 'FAIL'} ${task.id.padEnd(9)} ${String(turns).padStart(2)} turns ${String(calls).padStart(2)} calls ${String(seconds).padStart(3)} s${ok ? '' : `  ${why} got=${JSON.stringify(got).slice(0, 80)} said=${JSON.stringify(answer.slice(0, 160))}`}`);
    (await import('@/lib/browser-bridge/session')).browserRunEnded(key);
    // Its tabs go, so the group never fills up.
    const { extensionDriver } = await import('@/lib/browser-bridge/bridge');
    const driver = extensionDriver('chrome')!;
    for (const tab of await driver.call<Array<{ tabId: number; url: string }>>('tabs').catch(() => [])) if (tab.url.includes(key)) await driver.call('close', { tabId: tab.tabId }).catch(() => undefined);
  };

  try {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    (child.stdio[3] as NodeJS.WritableStream).write(`${JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: extensionFolder() } })}\0`);
    for (let i = 0; i < 60 && !linkStatus('chrome').connected; i += 1) await new Promise((resolve) => setTimeout(resolve, 250));
    if (!linkStatus('chrome').connected) throw new Error('The extension did not connect.');
    const only = flag('only')?.split(',');
    // Another set of tasks: a module whose default export is a list of the same shape.
    const tasks = flag('tasks') ? ((await import(path.resolve(flag('tasks')!))) as { default: Task[] }).default : TASKS;
    const queue = Array.from({ length: Number(flag('repeat') ?? 1) }, (_, round) => tasks.filter((task) => !only || only.includes(task.id)).map((task) => ({ task, round }))).flat();
    await Promise.all(Array.from({ length: Number(flag('lanes') ?? 4) }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await runTask(next.task, next.round); }));
    const passed = results.filter((item) => item.ok);
    const mean = (list: number[]) => (list.length ? (list.reduce((sum, value) => sum + value, 0) / list.length).toFixed(1) : '-');
    console.log(`TOTAL ${passed.length}/${results.length} passed; ${mean(results.map((item) => item.turns))} turns and ${mean(results.map((item) => item.seconds))} s a task`);
    if (flag('out')) appendFileSync(flag('out')!, `${JSON.stringify({ at: new Date().toISOString(), model, results })}\n`);
  } finally {
    child.kill();
    await stopBridge();
    site.close();
    site.closeAllConnections();
    await new Promise((resolve) => setTimeout(resolve, 500));
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    process.exit(0);
  }
}
void main();
