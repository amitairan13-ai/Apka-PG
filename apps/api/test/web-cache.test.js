// The app's memory of screens seen a moment ago must never bring back figures from before a save,
// even on a slow network where a screen's request finishes while the save is still going on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, currentGeneration, remember, rememberedGet } from '../../web/src/api.js';

test('a screen loaded while a save is going on is not remembered', async () => {
  let finishSave;
  globalThis.fetch = async (url, init) => {
    if (init.method === 'POST') {
      await new Promise((r) => (finishSave = r));
      return new Response('{"ok":true}', { status: 201 });
    }
    return new Response('{"dues":0}', { status: 200 }); // the old figure, before the save lands
  };
  const save = api('POST', '/properties/p/tenants/t/entries', { amount: 800000 });
  // The tenant's account is loaded while the save is still on its way.
  const gen = currentGeneration();
  const old = await api('GET', '/properties/p/tenants/t/account');
  remember('/properties/p/tenants/t/account', old.data, gen);
  finishSave();
  await save;
  assert.equal(rememberedGet('/properties/p/tenants/t/account'), null, 'old figures are forgotten');
  // Loaded after the save: remembered as usual.
  const gen2 = currentGeneration();
  remember('/x', { fresh: true }, gen2);
  assert.deepEqual(rememberedGet('/x'), { fresh: true });
});
