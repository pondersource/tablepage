// The pinned widget takes the server and drive separately. A drive permalink
// supplies both, so keep its server input as an internal value.
export function configureAtomicDriveLink(target: HTMLElement) {
  const form = target.querySelector<HTMLFormElement>('.rs-atomic-form');
  const server = form?.querySelector<HTMLInputElement>('#rs-atomic-server');
  const drive = form?.querySelector<HTMLInputElement>('#rs-atomic-drive');
  const label = drive?.labels?.item(0);
  if (!form || !server || !drive || !label) return;

  for (const serverLabel of server.labels ?? []) serverLabel.remove();
  server.type = 'hidden';
  server.hidden = true;
  drive.type = 'url';
  label.textContent = 'Atomic drive URL';

  const hint = document.createElement('p');
  hint.id = 'atomic-drive-hint';
  hint.textContent = 'Paste the drive URL. Make sure the drive is synced to that server.';
  drive.after(hint);
  drive.setAttribute('aria-describedby', hint.id);

  target.querySelector('.rs-choose-atomic')?.addEventListener('click', () => drive.focus());
  drive.addEventListener('input', () => drive.setCustomValidity(''));
  form.addEventListener('submit', event => {
    const link = new URL(drive.value);
    if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password) {
      event.preventDefault();
      event.stopImmediatePropagation();
      drive.setCustomValidity('Paste a full HTTP or HTTPS Atomic drive URL.');
      drive.reportValidity();
      return;
    }
    server.value = link.origin;
  }, { capture: true });
}
