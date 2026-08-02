import { inspectApkg } from '../anki/parser.js';

export function renderUpload(container, { onDeckInspected }) {
  container.innerHTML = `
    <div class="space-y-6">
      <div>
        <h1 class="text-2xl font-semibold">Anki Stream</h1>
        <p class="mt-1 text-sm text-slate-400">Hands-free audio training from your Anki decks.</p>
      </div>
      <label class="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-900 px-6 py-10 text-center cursor-pointer hover:border-slate-500">
        <span class="text-sm text-slate-300">Select an <span class="font-mono">.apkg</span> file</span>
        <input type="file" accept=".apkg" class="hidden" data-role="file-input" />
      </label>
      <p data-role="status" class="text-sm text-slate-400"></p>
    </div>
  `;

  const input = container.querySelector('[data-role="file-input"]');
  const status = container.querySelector('[data-role="status"]');

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    status.textContent = 'Reading deck…';
    try {
      const buffer = await file.arrayBuffer();
      const inspection = await inspectApkg(buffer);
      if (!inspection.models.length) {
        status.textContent = 'No simple front/back cards were found in this deck.';
        return;
      }
      status.textContent = '';
      onDeckInspected(inspection);
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : 'Failed to parse this deck.';
    }
  });
}
