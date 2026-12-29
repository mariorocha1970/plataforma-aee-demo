export function aeeModel(configured?: string) {
  const model = configured?.trim();
  return !model || /^gpt-5-mini(?:$|-\d{4}-\d{2}-\d{2}$)/i.test(model) ? "gpt-5.4-mini" : model;
}
