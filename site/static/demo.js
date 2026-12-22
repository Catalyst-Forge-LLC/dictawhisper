// Controls for the opening demo. The page is complete without this file.
// data-demo holds the state, such as "case=work view=clean". A menu with data-pick="case" or a
// button with data-set="view=padded" changes it. data-show="case=work" shows a part only when it matches.
for (const demo of document.querySelectorAll('[data-demo]')) {
	const pairs = (text) => text.split(' ').map((pair) => pair.split('='));
	const state = Object.fromEntries(pairs(demo.dataset.demo));
	const matches = (text) => pairs(text).every(([key, value]) => value.split('|').includes(state[key]));
	const show = () => {
		for (const [key, value] of Object.entries(state)) demo.setAttribute(`data-${key}`, value);
		for (const part of demo.querySelectorAll('[data-show]')) part.hidden = !matches(part.dataset.show);
		for (const button of demo.querySelectorAll('[data-set]')) button.setAttribute('aria-pressed', String(matches(button.dataset.set)));
		demo.dispatchEvent(new CustomEvent('demochange', { detail: state }));
	};
	const change = (key, value) => { state[key] = value; show(); };
	for (const button of demo.querySelectorAll('[data-set]')) {
		button.addEventListener('click', () => change(...button.dataset.set.split('=')));
	}
	for (const menu of demo.querySelectorAll('select[data-pick]')) {
		// Browsers can restore an earlier choice on reload, so the menu decides.
		state[menu.dataset.pick] = menu.value;
		menu.addEventListener('change', () => change(menu.dataset.pick, menu.value));
	}
	show();
}
