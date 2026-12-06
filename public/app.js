// FitRoom frontend — plain JS, no build step.
// Flow: upload photo -> pick garment -> POST /api/tryon -> before/after result.
// The API key never leaves the server; the browser only talks to /api/*.

const $ = (id) => document.getElementById(id);
const state = {
  catalog: null,
  selectedGarment: null,
  personDataUrl: null,
  personMime: null,
  lastResult: null,
};

const LOOKBOOK_KEY = 'fitroom.lookbook.v1';

// ---------- API status ----------
async function loadStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    const pill = $('apiStatus');
    pill.textContent = data.mode === 'live' ? '● Live · Clothsy API connected' : '● Demo mode · no API key yet';
    pill.classList.add(data.mode === 'live' ? 'live' : 'demo');
  } catch {
    $('apiStatus').textContent = '● API status unknown';
  }
}

// ---------- Catalogue ----------
async function loadCatalog() {
  const res = await fetch('/catalog.json');
  state.catalog = await res.json();
  const box = $('catalog');
  box.innerHTML = '';
  state.catalog.garments.forEach((g) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'garment';
    btn.dataset.id = g.id;
    btn.innerHTML = `
      <img src="${g.image}" alt="${g.title}" loading="lazy">
      <span class="g-body">
        <span class="g-title">${g.title}</span><br>
        <span class="g-price">$${g.price}</span>
        <span class="g-fit">${g.fitNote}</span>
      </span>`;
    btn.addEventListener('click', () => selectGarment(g.id));
    box.appendChild(btn);
  });
}

function selectGarment(id) {
  state.selectedGarment = id;
  document.querySelectorAll('.garment').forEach((el) =>
    el.classList.toggle('selected', el.dataset.id === id));
  updateTryonButton();
}

// ---------- Photo ----------
function setPhoto(dataUrl, mime) {
  state.personDataUrl = dataUrl;
  state.personMime = mime;
  $('photoPreview').src = dataUrl;
  $('photoPreview').hidden = false;
  $('dropzoneEmpty').hidden = true;
  $('clearPhotoBtn').hidden = false;
  updateTryonButton();
}

function clearPhoto() {
  state.personDataUrl = null;
  state.personMime = null;
  $('photoInput').value = '';
  $('photoPreview').hidden = true;
  $('dropzoneEmpty').hidden = false;
  $('clearPhotoBtn').hidden = true;
  updateTryonButton();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(jpeg|png)$/.test(file.type)) {
      reject(new Error('Please choose a JPEG or PNG photo.'));
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      reject(new Error('Photo must be under 4 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({ dataUrl: reader.result, mime: file.type });
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}

async function handlePhotoFile(file) {
  try {
    const { dataUrl, mime } = await readFileAsDataUrl(file);
    setPhoto(dataUrl, mime);
  } catch (err) {
    alert(err.message);
  }
}

async function useSamplePhoto() {
  try {
    const res = await fetch('/assets/model-sample.jpg');
    const blob = await res.blob();
    const { dataUrl, mime } = await readFileAsDataUrl(
      new File([blob], 'model-sample.jpg', { type: 'image/jpeg' }));
    setPhoto(dataUrl, mime);
  } catch {
    alert('Sample photo could not be loaded.');
  }
}

// ---------- Try-on ----------
function updateTryonButton() {
  const ready = Boolean(state.personDataUrl) && Boolean(state.selectedGarment)
    && $('consentBox').checked;
  $('tryonBtn').disabled = !ready;
  $('tryonHint').textContent = ready
    ? 'Ready — this uses 1 Clothsy try-on credit (demo mode uses none).'
    : 'Upload your photo, tick the consent box and pick a garment to start.';
}

const PROGRESS_STEPS = [
  'Uploading your photo…',
  'Starting the AI try-on…',
  'Generating your try-on — this usually takes under 30 seconds…',
  'Almost there…',
];

async function runTryon() {
  const garment = state.catalog.garments.find((g) => g.id === state.selectedGarment);
  if (!garment || !state.personDataUrl) return;

  $('tryonBtn').disabled = true;
  $('tryonError').hidden = true;
  $('result').hidden = true;
  $('progress').hidden = false;

  let step = 0;
  $('progressText').textContent = PROGRESS_STEPS[0];
  const timer = setInterval(() => {
    step = Math.min(step + 1, PROGRESS_STEPS.length - 1);
    $('progressText').textContent = PROGRESS_STEPS[step];
  }, 9000);

  try {
    const res = await fetch('/api/tryon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        person: state.personDataUrl,
        garmentId: garment.id,
        title: garment.title,
        consent: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Try-on failed (HTTP ${res.status}).`);
    showResult(data, garment);
  } catch (err) {
    const box = $('tryonError');
    box.textContent = err.message || 'Something went wrong. Please try again.';
    box.hidden = false;
  } finally {
    clearInterval(timer);
    $('progress').hidden = true;
    updateTryonButton();
  }
}

function showResult(data, garment) {
  state.lastResult = { ...data, garmentTitle: garment.title, garmentPrice: garment.price };
  $('resultTitle').textContent = `You wearing the ${garment.title}`;
  $('beforeImg').src = state.personDataUrl;
  $('afterImg').src = data.resultUrl;
  $('demoBadge').hidden = !data.demo;
  $('resultNote').textContent = data.note || '';
  $('downloadBtn').href = data.resultUrl;
  $('downloadBtn').download = `fitroom-${garment.id}-tryon.jpg`;
  $('result').hidden = false;
  // Size the "after" image to the compare box width so the slider lines up.
  const fitAfter = () => {
    $('afterImg').style.width = `${$('compare').clientWidth}px`;
  };
  fitAfter();
  window.addEventListener('resize', fitAfter, { once: true });
  $('compareSlider').value = 50;
  $('afterWrap').style.width = '50%';
  $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---------- Lookbook (localStorage) ----------
function loadLookbook() {
  try {
    return JSON.parse(localStorage.getItem(LOOKBOOK_KEY) || '[]');
  } catch {
    return [];
  }
}

function renderLookbook() {
  const looks = loadLookbook();
  const box = $('lookbook');
  if (!looks.length) {
    box.innerHTML = '<p class="empty">No saved looks yet — try something on and save it here.</p>';
    return;
  }
  box.innerHTML = '';
  looks.forEach((look, i) => {
    const div = document.createElement('div');
    div.className = 'look';
    div.innerHTML = `
      <img src="${look.resultUrl}" alt="${look.garmentTitle}">
      <div class="l-body">
        <strong>${look.garmentTitle}</strong> · $${look.garmentPrice}<br>
        <span class="small">${new Date(look.savedAt).toLocaleString()}${look.demo ? ' · demo preview' : ''}</span><br>
        <button type="button" class="btn ghost" data-i="${i}">Remove</button>
      </div>`;
    div.querySelector('button').addEventListener('click', () => {
      const all = loadLookbook();
      all.splice(i, 1);
      localStorage.setItem(LOOKBOOK_KEY, JSON.stringify(all));
      renderLookbook();
    });
    box.appendChild(div);
  });
}

function saveLook() {
  if (!state.lastResult) return;
  const looks = loadLookbook();
  if (looks.length >= 8) looks.shift();
  looks.push({
    resultUrl: state.lastResult.resultUrl,
    garmentTitle: state.lastResult.garmentTitle,
    garmentPrice: state.lastResult.garmentPrice,
    demo: state.lastResult.demo,
    savedAt: Date.now(),
  });
  localStorage.setItem(LOOKBOOK_KEY, JSON.stringify(looks));
  renderLookbook();
  $('saveLookBtn').textContent = '✓ Saved to my looks';
  setTimeout(() => { $('saveLookBtn').textContent = '💾 Save to my looks'; }, 2000);
}

// ---------- Wire up ----------
$('browseBtn').addEventListener('click', () => $('photoInput').click());
$('dropzone').addEventListener('click', (e) => {
  if (e.target.closest('#photoPreview')) return;
  $('photoInput').click();
});
$('photoInput').addEventListener('change', (e) => {
  if (e.target.files[0]) handlePhotoFile(e.target.files[0]);
});
$('dropzone').addEventListener('dragover', (e) => {
  e.preventDefault();
  $('dropzone').classList.add('dragover');
});
$('dropzone').addEventListener('dragleave', () => $('dropzone').classList.remove('dragover'));
$('dropzone').addEventListener('drop', (e) => {
  e.preventDefault();
  $('dropzone').classList.remove('dragover');
  if (e.dataTransfer.files[0]) handlePhotoFile(e.dataTransfer.files[0]);
});
$('sampleBtn').addEventListener('click', useSamplePhoto);
$('clearPhotoBtn').addEventListener('click', clearPhoto);
$('consentBox').addEventListener('change', updateTryonButton);
$('tryonBtn').addEventListener('click', runTryon);
$('saveLookBtn').addEventListener('click', saveLook);
$('tryAnotherBtn').addEventListener('click', () => {
  $('result').hidden = true;
  document.querySelector('.catalog').scrollIntoView({ behavior: 'smooth' });
});
$('compareSlider').addEventListener('input', (e) => {
  $('afterWrap').style.width = `${e.target.value}%`;
  $('afterImg').style.width = `${$('compare').clientWidth}px`;
});

loadStatus();
loadCatalog();
renderLookbook();
