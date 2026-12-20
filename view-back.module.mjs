// Health View's part of View Back (the shared PC host, ../view-back): a page in View Back Admin for
// the PIN, an account check and the local viewer, plus `view-back dev health-view`.
// Pieces load only when used, so registering never pulls in the PC tools.
export const module = {
  name: 'health-view',
  title: 'Health View',
  async admin(ctx) { return (await import('./scripts/pc.mjs')).healthAdmin(ctx); },
  async dev(ctx, {write = false} = {}) { return (await import('./scripts/pc.mjs')).startViewer(ctx, {write}); },
};
