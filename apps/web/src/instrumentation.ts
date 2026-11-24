/**
 * Runs once when a Next.js server starts, before it handles requests (the instrumentation file
 * convention). On the Node.js runtime it checks the settings are safe to start with, then
 * makes each request's connection address readable and registers the AI gateway core services
 * call (change request 022 C). Nothing is loaded on the
 * edge runtime: @hub/core and @hub/ai need Node.js.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { checkSettings, readVisitorAddresses, registerAiGateway } =
      await import('./instrumentation-node');
    checkSettings();
    readVisitorAddresses();
    registerAiGateway();
  }
}
