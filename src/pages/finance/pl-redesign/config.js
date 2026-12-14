/**
 * P&L write switch.
 *
 * Writes (create / edit / save / delete / close / reopen) are OFF unless the build sets
 * VITE_PNL_WRITES_ENABLED=true. Leave it unset for production until writes are approved and
 * have been verified end-to-end on a non-production Supabase project. With it off, the screens
 * get the read-only API (api/readApi.js) and every write control is disabled.
 *
 * Tests may pass `writesEnabled` to the app explicitly instead of using the build flag.
 */
export const PNL_WRITES_ENABLED = (() => {
  try {
    return import.meta.env?.VITE_PNL_WRITES_ENABLED === "true";
  } catch {
    return false;
  }
})();
