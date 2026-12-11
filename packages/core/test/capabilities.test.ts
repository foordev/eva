import { describe, expect, test } from "bun:test";
import { capabilitiesOf, fromFamily, fromMetadata, refusal } from "../src/capabilities";

describe("capabilities", () => {
  test("OpenRouter's own metadata is believed over the family map", () => {
    const metadata = {
      id: "some/model",
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      supported_parameters: ["tools", "tool_choice", "stream"],
    };
    const capabilities = capabilitiesOf("some/model", metadata);
    expect(capabilities).toEqual({ images: "yes", tools: "yes", streaming: "yes", source: "metadata" });
  });

  test("a text-only model is refused before the call, with the reason", () => {
    const metadata = { id: "x", architecture: { input_modalities: ["text"] } };
    const capabilities = capabilitiesOf("x", metadata);
    expect(capabilities.images).toBe("no");
    expect(refusal("x", capabilities, { images: true })).toContain("does not take images");
    expect(refusal("x", capabilities, { images: true })).toContain("its provider's own model list says so");
    // and it is still fine for text
    expect(refusal("x", capabilities, { tools: true })).toBeNull();
  });

  test("a family the map knows is answered without metadata", () => {
    expect(fromFamily("gpt-4o-mini")).toEqual({ images: "yes", tools: "yes" });
    expect(capabilitiesOf("gpt-3.5-turbo").source).toBe("family");
    expect(capabilitiesOf("llama-3.1-8b-instant").images).toBe("no");
  });

  test("a model nobody knows is unknown, and unknown lets the call through", () => {
    const capabilities = capabilitiesOf("acme/secret-model-9");
    expect(capabilities).toEqual({ images: "unknown", tools: "unknown", streaming: "unknown", source: "unknown" });
    expect(refusal("acme/secret-model-9", capabilities, { images: true, tools: true })).toBeNull();
  });

  test("a flat capabilities object and a supports_ flag are both read", () => {
    expect(fromMetadata({ capabilities: { vision: false, tools: true } })).toEqual({ images: "no", tools: "yes" });
    expect(fromMetadata({ supports_vision: true })).toEqual({ images: "yes" });
    expect(fromMetadata(null)).toEqual({});
  });
});
