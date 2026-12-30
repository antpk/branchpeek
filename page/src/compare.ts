// The picker of what is compared: two toggle buttons and the list of targets.

import type { Facts } from "./model.ts";
import {
  type Comparison,
  comparisonSentence,
  defaultComparison,
} from "./view.ts";

export type Picker = {
  uncommitted: HTMLButtonElement;
  branch: HTMLButtonElement;
  target: HTMLSelectElement;
  sentence: HTMLElement;
  reason: HTMLElement;
};

export function setUpPicker(
  picker: Picker,
  facts: Facts,
  changed: (comparison: Comparison) => void,
): void {
  let comparison = defaultComparison(facts);
  const reason =
    facts.head.kind === "unborn"
      ? "Comparing with a branch needs a first commit."
      : facts.targets.length === 0
        ? "There is no other branch to compare with."
        : null;

  picker.target.replaceChildren(
    ...facts.targets.map((target) => new Option(target.name, target.ref)),
  );
  picker.target.value =
    (comparison.mode === "branch" ? comparison.target.ref : null) ??
    facts.defaultTarget ??
    facts.targets[0]?.ref ??
    "";
  picker.uncommitted.disabled = false;
  picker.branch.disabled = reason !== null;
  picker.target.disabled = reason !== null;
  picker.reason.textContent = reason ?? "";
  picker.reason.hidden = reason === null;

  const show = (next: Comparison) => {
    comparison = next;
    const branch = comparison.mode === "branch";
    picker.uncommitted.setAttribute("aria-pressed", String(!branch));
    picker.branch.setAttribute("aria-pressed", String(branch));
    picker.sentence.textContent = comparisonSentence(facts, comparison);
    changed(comparison);
  };
  const branchChosen = () => {
    const target = facts.targets.find((t) => t.ref === picker.target.value);
    if (target) show({ mode: "branch", target });
  };
  picker.uncommitted.addEventListener("click", () =>
    show({ mode: "uncommitted" }),
  );
  picker.branch.addEventListener("click", branchChosen);
  picker.target.addEventListener("change", branchChosen);
  show(comparison);
}
