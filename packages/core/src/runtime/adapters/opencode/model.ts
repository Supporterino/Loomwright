export function splitModel(model: string): { providerID: string; id: string; variant?: string } {
  const slash = model.indexOf("/");
  const [id = "", variant] = model.slice(slash + 1).split("#");
  return { providerID: model.slice(0, slash), id, ...(variant ? { variant } : {}) };
}
