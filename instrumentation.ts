// Next.js calls register() once when the server starts. Background jobs that belong to the server go here.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startRestockScheduler } = await import("./lib/shop/scheduler");
  startRestockScheduler();
}
