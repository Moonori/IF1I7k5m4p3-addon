// Request a forced harvest without retaining the admin token. Kept independent
// of the DOM so response mapping is testable in Node and reusable in the dialog.

export async function runHarvestRefresh({ token, fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const value = String(token ?? '').trim();
  if (!value) return { kind: 'empty' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));

  try {
    const response = await fetchImpl(`/admin/refresh?token=${encodeURIComponent(value)}`, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (response.status === 401) return { kind: 'unauthorized' };
    if (response.status === 404) return { kind: 'disabled' };
    if (response.status !== 200 || !response.ok) return { kind: 'server' };

    const body = await response.json().catch(() => ({}));
    return { kind: 'success', running: body.running === true };
  } catch {
    return { kind: controller.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

// Browser binding for the analytics dialog. Node imports skip this branch.
if (typeof document !== 'undefined') {
  const openButton = document.getElementById('refresh-open');
  const dialog = document.getElementById('refresh-dialog');
  const form = document.getElementById('refresh-form');
  const input = document.getElementById('refresh-token');
  const submit = document.getElementById('refresh-submit');
  const cancel = document.getElementById('refresh-cancel');
  const done = document.getElementById('refresh-done');
  const resultRegion = document.getElementById('refresh-result');

  if (openButton && dialog && form && input && submit && cancel && done && resultRegion) {
    let pending = false;
    let finished = false;
    let requestId = 0;

    function renderResult(kind, message, withStatus = false) {
      resultRegion.replaceChildren();
      const note = document.createElement('p');
      note.className = `refresh-message ${kind}`;
      note.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      note.textContent = message;
      if (withStatus) {
        const link = document.createElement('a');
        link.href = '/status';
        link.textContent = 'Open live status';
        note.append(' ', link);
      }
      resultRegion.append(note);
    }

    function setPending(value) {
      pending = value;
      submit.disabled = value;
      submit.textContent = value ? 'Starting…' : 'Start Harvest';
    }

    function setFinished(value) {
      finished = value;
      input.disabled = value;
      cancel.hidden = value;
      submit.hidden = value;
      done.hidden = !value;
    }

    openButton.addEventListener('click', () => {
      resultRegion.replaceChildren();
      if (!dialog.open) dialog.showModal();
      input.focus();
    });
    cancel.addEventListener('click', () => dialog.close());
    done.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      requestId += 1;
      setPending(false);
      setFinished(false);
      input.value = '';
      resultRegion.replaceChildren();
      openButton.focus();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (pending || finished) return;
      const token = input.value.trim();
      if (!token) {
        renderResult('error', 'Enter the harvest admin token.');
        input.focus();
        return;
      }

      const thisRequest = ++requestId;
      setPending(true);
      const outcome = await runHarvestRefresh({ token });
      if (thisRequest !== requestId) return;
      setPending(false);

      if (outcome.kind === 'success') {
        input.value = '';
        renderResult('success', 'Harvest started. The next stream counts will update after the scan.', true);
        setFinished(true);
        done.focus();
      } else if (outcome.kind === 'unauthorized') {
        renderResult('error', 'That admin token was rejected. Check F1_ADMIN_TOKEN and try again.');
        input.focus();
        input.select();
      } else if (outcome.kind === 'disabled') {
        renderResult('error', 'Force refresh is disabled on this deployment. Set F1_ADMIN_TOKEN and restart the addon.');
      } else if (outcome.kind === 'timeout') {
        renderResult('error', 'The refresh request timed out. Try again.');
      } else if (outcome.kind === 'network') {
        renderResult('error', 'Could not reach the addon. Check your connection and try again.');
      } else {
        renderResult('error', 'The addon could not start a harvest because of a server error. Try again.');
      }
    });
  }
}
