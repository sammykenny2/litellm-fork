import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render as rtlRender, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPLIANCE_FRAMEWORK_LABEL_KEYS, getFrameworks } from "@/data/compliancePrompts";
import i18n from "@/i18n/i18n";
import ComplianceUI from "./ComplianceUI";

const render = (ui: ReactElement) =>
  rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const firstFramework = getFrameworks()[0];
const firstFrameworkLabel = i18n.t(COMPLIANCE_FRAMEWORK_LABEL_KEYS[firstFramework.name]);
const firstFrameworkPromptCount = firstFramework.categories.reduce((total, c) => total + c.prompts.length, 0);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const frameworkToggle = () =>
  screen.getByRole("button", {
    name: new RegExp(`^${escapeRegExp(firstFrameworkLabel)}\\s*${firstFrameworkPromptCount} prompts`),
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ComplianceUI framework library", () => {
  it("renders the framework rows without React reporting a button nested inside another button", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<ComplianceUI accessToken={null} />);

    const nestingErrors = consoleError.mock.calls.filter((call) =>
      call.some((part) => typeof part === "string" && part.includes("cannot be a descendant of")),
    );
    expect(nestingErrors, JSON.stringify(nestingErrors)).toEqual([]);
  });

  it("selects a framework's prompts without toggling the row, and toggles the row without changing the selection", async () => {
    render(<ComplianceUI accessToken={null} />);
    const initiallyExpanded = frameworkToggle().getAttribute("aria-expanded") === "true";
    const row = screen.getByRole("group", { name: firstFrameworkLabel });

    await userEvent.click(within(row).getByRole("button", { name: "All" }));

    expect(frameworkToggle()).toHaveAttribute("aria-expanded", String(initiallyExpanded));
    expect(frameworkToggle()).toHaveTextContent(`${firstFrameworkPromptCount} prompts${firstFrameworkPromptCount}`);

    await userEvent.click(frameworkToggle());

    expect(frameworkToggle()).toHaveAttribute("aria-expanded", String(!initiallyExpanded));
    expect(within(row).getByRole("button", { name: "Clear" })).toBeInTheDocument();
  });
});
