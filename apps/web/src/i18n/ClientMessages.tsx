import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";

import { ConfirmProvider } from "@/components/ui/confirm-dialog";

import namespaces from "./client-namespaces.json";
import { pickMessages } from "./pick";

export type MessageScope = Exclude<keyof typeof namespaces, "base">;

/**
 * Sends the browser the messages of one part of the app instead of the whole
 * catalog. The lists are derived from the client components of every route
 * (`pnpm --filter web generate:client-namespaces`), and a test fails when one
 * is out of date. The confirmation dialog is here so that what it is given to
 * show reads the same messages as the page that asked.
 */
export async function ClientMessages({ scope, children }: { scope: MessageScope; children: React.ReactNode }) {
  return (
    <NextIntlClientProvider messages={pickMessages(await getMessages(), namespaces[scope])}>
      <ConfirmProvider>{children}</ConfirmProvider>
    </NextIntlClientProvider>
  );
}
