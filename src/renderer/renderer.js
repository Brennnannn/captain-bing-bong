'use strict';

const $ = (id) => document.getElementById(id);
let bongs = 0;

window.bingBong.getInfo().then(({ version, platform }) => {
  $('meta').textContent = `v${version} · ${platform}`;
});

$('bong').addEventListener('click', () => {
  bongs += 1;
  $('count').textContent = `${bongs} bong${bongs === 1 ? '' : 's'}`;
});

$('hide').addEventListener('click', () => window.bingBong.hide());
$('quit').addEventListener('click', () => window.bingBong.quit());

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.bingBong.hide();
});
