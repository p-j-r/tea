/* Runs the Rust app next to the page, because only a worker may write to the plan file directly. */
import init, { Tea } from './tea_web.js';

let tea;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Another window lets go of the file when it is hidden or closed, which can take a moment. */
async function openFile() {
  const folder = await navigator.storage.getDirectory();
  const handle = await folder.getFileHandle('tea.redb', { create: true });
  for (let left = 40; ; left -= 1) {
    try {
      return await handle.createSyncAccessHandle();
    } catch (err) {
      if (err.name !== 'NoModificationAllowedError' || !left) throw err;
      await pause(250);
    }
  }
}

async function open() {
  if (!navigator.storage?.getDirectory) throw new DOMException('', 'NotSupportedError');
  const [file] = await Promise.all([openFile(), init({ module_or_path: new URL('tea_web_bg.wasm', import.meta.url) })]);
  tea = new Tea(file);
}
const opened = open().then(
  () => postMessage({ id: 'open' }),
  (err) => postMessage({ id: 'open', problem: { name: err.name, message: err.message } })
);

onmessage = async ({ data: { id, method, path, body } }) => {
  await opened;
  try {
    const answer = await tea.request(method, path, body);
    postMessage({ id, status: answer.status, kind: answer.kind, body: answer.body });
    answer.free();
  } catch (err) {
    postMessage({ id, status: 500, failed: String(err?.message || err) });
  }
};
