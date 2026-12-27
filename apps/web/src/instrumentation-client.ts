// Runs before hydration, so this listener is on the window before the router's:
// the only way an unsaved-changes guard can see Back and Forward first.
import "@/lib/history-guard";
