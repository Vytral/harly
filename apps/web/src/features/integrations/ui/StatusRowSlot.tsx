"use client";

import { createContext, useContext, type ReactNode } from "react";

const StatusRow = createContext<ReactNode>(null);

/** Hands a provider panel the server-rendered status row of its integration. */
export function StatusRowProvider({ row, children }: { row: ReactNode; children: ReactNode }) {
  return <StatusRow.Provider value={row}>{children}</StatusRow.Provider>;
}

/** Where a panel shows it: under its header. */
export function StatusRowSlot() {
  return useContext(StatusRow);
}
