const $ = (id) => document.getElementById(id);
let now = {};
async function ask(what) {
  now = await chrome.runtime.sendMessage({ do: what });
  const on = now.status === 'online';
  $('dot').className = now.paused ? 'paused' : on ? 'on' : '';
  $('words').textContent = now.paused ? 'Paused' : on ? 'Connected' : 'Codoptic is not running';
  $('hint').textContent = now.paused
    ? 'The agent cannot read or use anything in this browser.'
    : on
      ? `The agent can use the ${now.tabs === 1 ? '1 tab' : `${now.tabs} tabs`} in the Codoptic group. It asks you before it clicks or types.`
      : 'Start Codoptic on this computer, then open its Settings, Browsers.';
  $('share').textContent = now.shared ? 'Take this tab back' : 'Let Codoptic use this tab';
  $('share').disabled = !now.shareable && !now.shared;
  $('pause').textContent = now.paused ? 'Resume' : 'Pause in this browser';
}
$('share').addEventListener('click', () => ask(now.shared ? 'unshare' : 'share'));
$('pause').addEventListener('click', () => ask(now.paused ? 'resume' : 'pause'));
ask('status').then(() => { if (now.status !== 'online') setTimeout(() => ask('status'), 1500); });
