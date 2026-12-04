import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import { CapacityBar } from "./CapacityBar";

const fillWidth = () =>
  (screen.getByRole("progressbar").firstElementChild as HTMLElement).style.width;

describe("CapacityBar", () => {
  it("is at 0% when Side A is empty", () => {
    render(<CapacityBar format="C-60" tracks={[]} />);
    expect(fillWidth()).toBe("0%");
  });

  it("stays below 100% while time remains (1799 of 1800 seconds)", () => {
    render(<CapacityBar format="C-60" tracks={[makeTrack({ duration_sec: 1799 })]} />);
    expect(fillWidth()).toBe("99%");
    expect(screen.getByText("00:01 left")).toBeInTheDocument();
  });

  it("reaches 100% only when the side is exactly full", () => {
    render(<CapacityBar format="C-60" tracks={[makeTrack({ duration_sec: 1800 })]} />);
    expect(fillWidth()).toBe("100%");
    expect(screen.getByText("00:00 left")).toBeInTheDocument();
  });
});
