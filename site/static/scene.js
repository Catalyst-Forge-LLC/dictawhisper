// Two-state demo for the opening scene. The page is complete without this file.
// data-scene holds the current state, data-set changes it, data-when shows in one state only.
for (const scene of document.querySelectorAll('[data-scene]')) {
	const buttons = [...scene.querySelectorAll('[data-set]')];
	const parts = [...scene.querySelectorAll('[data-when]')];
	for (const button of buttons) {
		button.addEventListener('click', () => {
			scene.dataset.scene = button.dataset.set;
			for (const part of parts) part.hidden = part.dataset.when !== scene.dataset.scene;
			for (const other of buttons) {
				if (other.hasAttribute('aria-pressed')) other.setAttribute('aria-pressed', String(other.dataset.set === scene.dataset.scene));
			}
			// A button that just hid itself hands focus to the one that replaced it.
			if (button.hidden) buttons.find((other) => !other.hidden)?.focus();
		});
	}
}
