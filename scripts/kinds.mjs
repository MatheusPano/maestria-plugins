const hasProcess = (main) => (typeof main === 'string' ? main.trim() !== '' : Array.isArray(main) ? main.length > 0 : main != null && typeof main === 'object' && Object.keys(main).length > 0);

export const kinds = (m) => {
  const c = m.contributes ?? {};
  const feature =
    hasProcess(m.main) ||
    c.commands?.length > 0 ||
    c.settings?.length > 0 ||
    Boolean(c.sidebar) ||
    Boolean(c.screen) ||
    c.suggestions != null ||
    c.tools?.length > 0;
  return [...(c.themes?.length > 0 ? ['theme'] : []), ...(feature ? ['feature'] : [])];
};
