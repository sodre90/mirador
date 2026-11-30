import { describe, expect, test } from "bun:test";
import type { SessionConfigOption } from "@agentclientprotocol/sdk/unstable";
import { choiceGroups, filterChoiceGroups } from "../web/choices.ts";
import { nameWithPrice } from "../web/model-names.ts";

type SelectOption = Extract<SessionConfigOption, { type: "select" }>;

const flat: SelectOption = {
  id: "model",
  name: "Model",
  type: "select",
  currentValue: "hf/kimi-k3",
  options: [
    { value: "hf/kimi-k3", name: "Hugging Face/Kimi K3" },
    { value: "hf/glm-5", name: "Hugging Face/GLM-5" },
    { value: "anthropic/opus", name: "Anthropic/Claude Opus 5.5" },
    { value: "local", name: "Local model" },
  ],
};

describe("choices", () => {
  test("flat options are grouped by the provider before the slash, with or without spaces around it", () => {
    expect(choiceGroups(flat).map(({ name, choices }) => [name, choices.map(({ label }) => label)])).toEqual([
      ["Hugging Face", ["Kimi K3", "GLM-5"]],
      ["Anthropic", ["Claude Opus 5.5"]],
      ["", ["Local model"]],
    ]);
    const spaced: SelectOption = {
      ...flat,
      options: [
        { value: "e2e/scripted", name: "E2E / Scripted" },
        { value: "spare/spare-1", name: "Spare / Spare model 1" },
      ],
    };
    expect(choiceGroups(spaced)).toEqual([
      { name: "E2E", choices: [{ value: "e2e/scripted", label: "Scripted", name: "E2E / Scripted", description: null }] },
      { name: "Spare", choices: [{ value: "spare/spare-1", label: "Spare model 1", name: "Spare / Spare model 1", description: null }] },
    ]);
  });

  test("the agent's own groups are kept", () => {
    const grouped: SelectOption = { ...flat, options: [{ group: "a", name: "Anthropic", options: [{ value: "opus", name: "Opus" }] }] };
    expect(choiceGroups(grouped)).toEqual([{ name: "Anthropic", choices: [{ value: "opus", label: "Opus", name: "Opus", description: null }] }]);
  });

  test("every typed word must match the provider, name or id, in any order", () => {
    const groups = choiceGroups(flat);
    expect(filterChoiceGroups(groups, "k3 hugging").flatMap(({ choices }) => choices.map(({ value }) => value))).toEqual(["hf/kimi-k3"]);
    expect(filterChoiceGroups(groups, "anthropic").map(({ name }) => name)).toEqual(["Anthropic"]);
    expect(filterChoiceGroups(groups, "  ")).toBe(groups);
    expect(filterChoiceGroups(groups, "nothing like it")).toEqual([]);
  });
});

test("a model Copilot prices shows its price category and multiplier beside its name, in a flat and in a grouped list", () => {
  const option = (options: SelectOption["options"]): SelectOption => ({ id: "model", name: "Model", category: "model", type: "select", currentValue: "a", options });
  const opus = { value: "opus", name: "Claude Opus 5.5", _meta: { copilotUsage: "15x", copilotPriceCategory: "high" } };
  const auto = { value: "auto", name: "Auto", _meta: null };
  expect(choiceGroups(option([opus, auto])).flatMap(({ choices }) => choices.map(({ label }) => label))).toEqual(["Claude Opus 5.5 · high cost · 15x", "Auto"]);
  expect(choiceGroups(option([{ group: "g", name: "Copilot", options: [opus, auto] }])).flatMap(({ choices }) => choices.map(({ name }) => name))).toEqual([
    "Claude Opus 5.5 · high cost · 15x",
    "Auto",
  ]);
});

test("a model's name carries whichever of its price category and multiplier Copilot sends, and ignores a category it doesn't know", () => {
  const named = (_meta: Record<string, unknown> | null) => nameWithPrice({ value: "m", name: "Model", _meta });
  expect(named({ copilotPriceCategory: "very_high" })).toBe("Model · very high cost");
  expect(named({ copilotUsage: "1x" })).toBe("Model · 1x");
  expect(named({ copilotUsage: "1x", copilotPriceCategory: "medium" })).toBe("Model · medium cost · 1x");
  expect(named(null)).toBe("Model");
  expect(named({ copilotUsage: "1x", copilotPriceCategory: "astronomical" })).toBe("Model · 1x");
  expect(named({ copilotPriceCategory: 3 })).toBe("Model");
});
