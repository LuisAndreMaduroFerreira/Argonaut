import { useCallback, useEffect, useState } from "react";
import { fetchAssistantStatus } from "../lib/assistantClient";
import type { AssistantStatus } from "../types";

// null until the first answer; an unreachable API counts as not configured. The browser
// version has no assistant, so it doesn't ask (enabled false).
export function useAssistantStatus(enabled = true) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);

  const refresh = useCallback(async (): Promise<AssistantStatus> => {
    const next = await fetchAssistantStatus().catch(() => ({ configured: false, model: "", settingsFile: "" }));
    setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
    else setStatus({ configured: false, model: "", settingsFile: "" });
  }, [refresh, enabled]);

  return { status, refresh };
}
