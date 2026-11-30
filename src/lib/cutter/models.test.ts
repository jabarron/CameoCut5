import { describe, expect, it } from "vitest";
import { modelForBluetoothFirmware, modelForUsb, usbFilters } from "./models";
import { layoutJob } from "./job";

describe("Cameo 5 Alpha", () => {
  it("is found by its own USB vendor id (0x3844), not Graphtec's 0x0b4d", () => {
    expect(modelForUsb(0x3844, 0x0001)?.id).toBe("silhouette-cameo5-alpha");
    expect(usbFilters()).toContainEqual({ vendorId: 0x3844, productId: 0x0001 });
  });

  it("is identified from its Bluetooth firmware reply", () => {
    expect(modelForBluetoothFirmware("CAMEO 5 ALPHA V1.02")?.model.id).toBe("silhouette-cameo5-alpha");
    expect(modelForBluetoothFirmware("CAMEO 4 V1.10")?.model.id).toBe("silhouette-cameo4");
  });

  it("waits long enough for its mark search (it answers after about 48 s)", () => {
    expect(modelForUsb(0x3844, 0x0001)!.regmarkTimeoutMs! >= 90_000).toBe(true);
  });

  it("accepts both standard and four-corner registration marks", () => {
    const model = modelForUsb(0x3844, 0x0001)!;
    const sheet = { name: "Letter", widthMm: 215.9, heightMm: 279.4 };
    expect(layoutJob(sheet, model, "standard").regmarks?.style).toBe("standard");
    expect(layoutJob(sheet, model, "four_corner").regmarks?.style).toBe("four_corner");
  });
});
