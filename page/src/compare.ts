// The picker of what is compared: two toggle buttons and the list of targets.

import { nextComparison } from "./fresh.ts";
import type { Facts } from "./model.ts";
import { setText } from "./text.ts";
import { type Comparison, comparisonSentence } from "./view.ts";

export type Picker = {
  uncommitted: HTMLButtonElement;
  branch: HTMLButtonElement;
  target: HTMLSelectElement;
  sentence: HTMLElement;
  reason: HTMLElement;
};

export function setUpPicker(
  picker: Picker,
  chosen: () => void,
): {
  /** Takes newly read facts. `draw` then puts them into words. */
  update(facts: Facts): Comparison;
  draw(): void;
} {
  let facts: Facts | null = null;
  let comparison: Comparison | null = null;
  let listed = "";
  let notice: string | null = null;

  const draw = () => {
    if (!facts || !comparison) return;
    const reason =
      facts.head.kind === "unborn"
        ? "Comparing with a branch needs a first commit."
        : facts.targets.length === 0
          ? "There is no other branch to compare with."
          : null;
    picker.uncommitted.disabled = false;
    picker.branch.disabled = reason !== null;
    picker.target.disabled = reason !== null;
    const why = [notice, reason].filter((text) => text !== null).join(" ");
    setText(picker.reason, why);
    picker.reason.hidden = why === "";
    const branch = comparison.mode === "branch";
    picker.uncommitted.setAttribute("aria-pressed", String(!branch));
    picker.branch.setAttribute("aria-pressed", String(branch));
    const sentence = comparisonSentence(facts, comparison);
    setText(picker.sentence, sentence);
    // The line is cut off where it does not fit.
    picker.sentence.title = sentence;
    const target = picker.target.selectedOptions[0]?.text ?? "";
    picker.target.title = target;
    const name = target === "" ? "Branch →" : `Branch → ${target}`;
    picker.branch.setAttribute("aria-label", name);
    picker.branch.title = name;
  };

  const choose = (next: Comparison) => {
    comparison = next;
    notice = null;
    draw();
    chosen();
  };
  const branchChosen = () => {
    const target = facts?.targets.find((t) => t.ref === picker.target.value);
    if (target) choose({ mode: "branch", target });
  };
  picker.uncommitted.addEventListener("click", () =>
    choose({ mode: "uncommitted" }),
  );
  picker.branch.addEventListener("click", branchChosen);
  picker.target.addEventListener("change", branchChosen);

  return {
    update(next) {
      const before = picker.target.value;
      facts = next;
      const found = nextComparison(facts, comparison);
      comparison = found.comparison;
      notice = found.notice ?? notice;
      // Refilling the list would close it if it is open.
      const names = JSON.stringify(facts.targets);
      if (names !== listed) {
        listed = names;
        picker.target.replaceChildren(
          ...facts.targets.map((t) => new Option(t.name, t.ref)),
        );
        const wanted = [
          comparison.mode === "branch" ? comparison.target.ref : before,
          facts.defaultTarget,
          facts.targets[0]?.ref,
        ];
        picker.target.value =
          wanted.find((ref) => facts?.targets.some((t) => t.ref === ref)) ?? "";
      } else if (comparison.mode === "branch") {
        picker.target.value = comparison.target.ref;
      }
      return comparison;
    },
    draw,
  };
}
