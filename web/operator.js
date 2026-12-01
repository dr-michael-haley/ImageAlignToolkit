"use strict";

function displayOperator() {
  $("changeOperator").textContent = app.operator?.name ? "Operator · " + app.operator.name : "Set operator";
}

function promptOperator() {
  const dialog = $("operatorDialog");
  if (dialog.open) return;
  $("operatorName").value = app.operator?.name || "";
  $("operatorCancel").hidden = !app.operator;
  $("operatorError").textContent = "";
  $("operatorContinue").disabled = false;
  dialog.showModal();
  $("operatorName").select();
}

function openOperatorSession(token, supported) {
  app.operator = null;
  $("changeOperator").hidden = !token || !supported;
  if (!token || !supported) return;
  // Scope the remembered name to this tab and workstation launch.
  try {
    const saved = JSON.parse(sessionStorage.getItem("imagealign.operator"));
    if (saved?.token === token && saved.operator?.id) app.operator = saved.operator;
  } catch { /* Storage is optional on managed browsers. */ }
  displayOperator();
  if (!app.operator) promptOperator();
}

document.addEventListener("DOMContentLoaded", () => {
  $("changeOperator").onclick = promptOperator;
  $("operatorCancel").onclick = () => $("operatorDialog").close();
  $("operatorDialog").oncancel = (event) => {
    if (!app.operator || $("operatorContinue").disabled) event.preventDefault();
  };
  $("operatorForm").onsubmit = async (event) => {
    event.preventDefault();
    const submit = $("operatorContinue");
    if (submit.disabled) return;
    const token = app.token;
    const name = $("operatorName").value.trim();
    if (app.operator?.name === name) {
      $("operatorDialog").close();
      return;
    }
    submit.disabled = true;
    $("operatorCancel").disabled = true;
    try {
      const operator = await request("/api/operator", { name });
      if (token !== app.token) return;
      app.operator = operator;
      try {
        sessionStorage.setItem("imagealign.operator", JSON.stringify({ token, operator }));
      } catch { /* The current tab still retains its operator in memory. */ }
      displayOperator();
      $("operatorDialog").close();
    } catch (error) {
      $("operatorError").textContent = error.message;
    } finally {
      submit.disabled = false;
      $("operatorCancel").disabled = false;
    }
  };
});
