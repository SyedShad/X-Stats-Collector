const form = document.querySelector("#searchForm");
const searchButton = document.querySelector("#searchButton");
const exportButton = document.querySelector("#exportButton");
const message = document.querySelector("#message");
const resultTitle = document.querySelector("#resultTitle");
const summaryGrid = document.querySelector("#summaryGrid");
const tableWrap = document.querySelector("#tableWrap");
const resultsBody = document.querySelector("#resultsBody");
const totalMatches = document.querySelector("#totalMatches");
const usersScanned = document.querySelector("#usersScanned");
const endpointUsed = document.querySelector("#endpointUsed");
const apiRequests = document.querySelector("#apiRequests");
const rateRemaining = document.querySelector("#rateRemaining");
const startDate = document.querySelector("#startDate");
const endDate = document.querySelector("#endDate");
const includeQuoteSources = document.querySelector("#includeQuoteSources");
const quoteSourceAccounts = document.querySelector("#quoteSourceAccounts");

let currentResults = [];

function toDateInputValue(date) {
  return date.toISOString().slice(0, 10);
}

function setDefaultDates() {
  const today = new Date();
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - 6);
  startDate.value = toDateInputValue(start);
  endDate.value = toDateInputValue(today);
}

function setMessage(text, type = "") {
  message.textContent = text;
  message.className = `message${type ? ` ${type}` : ""}`;
}

function getFormPayload() {
  const formData = new FormData(form);
  return {
    bearerToken: String(formData.get("bearerToken") || "").trim(),
    usernames: String(formData.get("usernames") || "").trim(),
    terms: String(formData.get("terms") || "").trim(),
    mention: String(formData.get("mention") || "").trim(),
    timelineScan: formData.get("timelineScan") === "on",
    includeQuoteSources: formData.get("includeQuoteSources") === "on",
    quoteSourceAccounts: String(formData.get("quoteSourceAccounts") || "").trim(),
    startDate: String(formData.get("startDate") || "").trim(),
    endDate: String(formData.get("endDate") || "").trim(),
    endpoint: String(formData.get("endpoint") || "recent"),
    maxPagesPerQuery: Number(formData.get("maxPagesPerQuery") || 1),
    excludeRetweets: formData.get("excludeRetweets") === "on",
    excludeReplies: formData.get("excludeReplies") === "on",
  };
}

function formatNumber(value) {
  if (value === null || value === undefined || value === "") return "N/A";
  return new Intl.NumberFormat().format(Number(value));
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function cell(text) {
  const td = document.createElement("td");
  td.textContent = text ?? "";
  return td;
}

function renderResults(payload) {
  currentResults = payload.results || [];
  resultsBody.replaceChildren();

  totalMatches.textContent = String(currentResults.length);
  usersScanned.textContent = String(payload.summary?.users ?? 0);
  endpointUsed.textContent = payload.summary?.endpoint || "recent";
  apiRequests.textContent = String(payload.summary?.apiRequests ?? 0);
  rateRemaining.textContent =
    payload.summary?.rateLimit?.remaining === null || payload.summary?.rateLimit?.remaining === undefined
      ? "N/A"
      : String(payload.summary.rateLimit.remaining);
  summaryGrid.hidden = false;

  if (!currentResults.length) {
    resultTitle.textContent = "No matching posts";
    tableWrap.hidden = true;
    exportButton.disabled = true;
    setMessage("No matching posts were found for the selected users and date window.", "success");
    return;
  }

  for (const row of currentResults) {
    const tr = document.createElement("tr");
    tr.append(
      cell(row.username),
      cell(formatDate(row.createdAt)),
      cell(row.text),
      cell(formatNumber(row.views)),
      cell(formatNumber(row.reposts)),
      cell(formatNumber(row.bookmarks)),
      cell(formatNumber(row.likes)),
      cell(formatNumber(row.replies)),
      cell(formatNumber(row.quotes)),
    );

    tr.append(cell(row.quoteSource || ""));

    const quotedPostCell = document.createElement("td");
    if (row.quotedPostUrl) {
      const quotedLink = document.createElement("a");
      quotedLink.href = row.quotedPostUrl;
      quotedLink.target = "_blank";
      quotedLink.rel = "noreferrer";
      quotedLink.textContent = "Quoted post";
      quotedPostCell.append(quotedLink);
    }
    tr.append(quotedPostCell, cell(row.matchedReason));

    const linkCell = document.createElement("td");
    const link = document.createElement("a");
    link.href = row.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "Open post";
    linkCell.append(link);
    tr.append(linkCell);
    resultsBody.append(tr);
  }

  resultTitle.textContent = `${currentResults.length} matching post${currentResults.length === 1 ? "" : "s"}`;
  tableWrap.hidden = false;
  exportButton.disabled = false;
  setMessage("Search complete. Review the table below or export the results as CSV.", "success");
}

function csvEscape(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportCsv() {
  if (!currentResults.length) return;

  const headers = [
    "Username",
    "Created At",
    "Tweet URL",
    "Tweet Text",
    "Views",
    "RT",
    "Bookmarks",
    "Likes",
    "Replies",
    "Quotes",
    "Quote Source",
    "Quoted Post URL",
    "Matched Reason",
    "Tweet ID",
  ];

  const rows = currentResults.map((row) => [
    row.username,
    row.createdAt,
    row.url,
    row.text,
    row.views ?? "",
    row.reposts,
    row.bookmarks ?? "",
    row.likes,
    row.replies,
    row.quotes,
    row.quoteSource || "",
    row.quotedPostUrl || "",
    row.matchedReason,
    row.id,
  ]);

  const csv = [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `x-stats-results-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  currentResults = [];
  exportButton.disabled = true;
  tableWrap.hidden = true;
  summaryGrid.hidden = true;
  resultsBody.replaceChildren();
  resultTitle.textContent = "Searching...";
  setMessage("Searching X. This can take a moment when multiple usernames are included.");
  searchButton.disabled = true;
  searchButton.textContent = "Searching...";

  try {
    const response = await fetch("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(getFormPayload()),
    });
    const payload = await response.json();
    if (!response.ok) {
      const resetText = payload.rateLimitReset
        ? ` Retry after ${new Date(payload.rateLimitReset).toLocaleString()}.`
        : "";
      const requestText = payload.apiRequests ? ` API requests completed before the error: ${payload.apiRequests}.` : "";
      throw new Error(`${payload.error || "Search failed."}${resetText}${requestText}`);
    }
    renderResults(payload);
  } catch (error) {
    resultTitle.textContent = "Search failed";
    setMessage(error.message || "Search failed.", "error");
  } finally {
    searchButton.disabled = false;
    searchButton.textContent = "Search posts";
  }
});

exportButton.addEventListener("click", exportCsv);
includeQuoteSources.addEventListener("change", () => {
  quoteSourceAccounts.disabled = !includeQuoteSources.checked;
});
setDefaultDates();
