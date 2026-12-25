export type ConnectionNotice = { text: string; failed: boolean };

/** What to say when Google sends someone back to Sticky. */
export const GOOGLE_RETURN_NOTICES: Record<string, ConnectionNotice> = {
  connected: { text: "Google is connected. Sticky and Google stay separate until you ask for a transfer.", failed: false },
  cancelled: { text: "Google was not connected. You cancelled before finishing, and nothing changed.", failed: true },
  failed: { text: "Google could not be connected. Nothing changed. Try Connect Google again.", failed: true },
};
