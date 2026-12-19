function escapeWorkflowCommandValue(value) {
  return String(value ?? "")
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A")
    .replaceAll(":", "%3A")
    .replaceAll(",", "%2C");
}

export default class GithubActionsReporter {
  onTestEnd(test, result) {
    if (process.env.GITHUB_ACTIONS !== "true" || !["failed", "timedOut", "interrupted"].includes(result.status)) return;

    const details = result.errors
      .map(error => [error.message, error.stack].filter(Boolean).join("\n"))
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 10_000) || `Test ended with status ${result.status}.`;
    const file = test.location.file.replace(`${process.cwd()}/`, "");
    const title = test.titlePath().join(" › ");

    console.log(
      `::error file=${escapeWorkflowCommandValue(file)},line=${test.location.line},title=${escapeWorkflowCommandValue(title)}::${escapeWorkflowCommandValue(details)}`
    );
  }
}
