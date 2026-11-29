import { checkCompiledContract, compileContract, draftHeaderContract } from './guard-engine.js';
import { compareReleaseHeaders, forecastHeaderMutations } from './guard-breakage-lab.js';
import { reviewCompiledContract } from './guard-contract-review.js';

async function read(input, label, limit) {
  if (typeof input === 'string') return input;
  if (input.size > limit * 1024 * 1024) throw new Error(label + ' exceeds the ' + limit + ' MiB limit.');
  if (!input.size) throw new Error(label + ' file is empty.');
  const bytes = await input.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(label + ' file must be valid UTF-8.');
  }
}

self.addEventListener('message', async ({ data }) => {
  const { task, contract, csv, delimiter, header } = data;
  let field = 'csv';
  let details;
  let review;
  try {
    if (task === 'draft') {
      self.postMessage({ draft: draftHeaderContract(await read(csv, 'CSV', 8), delimiter) });
      return;
    }
    field = 'contract';
    const source = await read(contract, 'Contract', 1);
    const compiled = compileContract(source);
    if (task === 'lab') {
      self.postMessage({ forecast: forecastHeaderMutations(compiled, header) });
      return;
    }
    if (task === 'compare-release') {
      field = 'candidate';
      const candidate = await read(csv, 'Candidate CSV', 8);
      self.postMessage({ comparison: compareReleaseHeaders(compiled, header, candidate) });
      return;
    }
    details = {
      source: typeof contract === 'string' ? null : source,
      count: compiled.integrations.length,
    };
    review = reviewCompiledContract(compiled);
    if (task === 'review') {
      self.postMessage({ details, review });
      return;
    }
    if (task === 'validate') {
      self.postMessage({ details, review });
      return;
    }
    field = 'csv';
    const report = checkCompiledContract(compiled, await read(csv, 'CSV', 8));
    self.postMessage({ details, report, review });
  } catch (error) {
    self.postMessage({ details, review, field, error: error.message });
  }
});
