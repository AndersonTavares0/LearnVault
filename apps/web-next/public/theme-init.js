// Set the saved theme and surface before first paint, even before the app loads.
// A separate file, not an inline script, because the Content-Security-Policy allows only 'self' scripts.
(function () {
	var root = document.documentElement;
	var theme = 'system';
	var surface = 'paper';
	try {
		var parsed = JSON.parse(window.localStorage.getItem('learnvault-appearance'));
		if (parsed && (parsed.theme === 'light' || parsed.theme === 'dark')) theme = parsed.theme;
		if (parsed && (parsed.surface === 'crisp' || parsed.surface === 'sepia')) surface = parsed.surface;
		if (parsed && parsed.surface === 'warm') surface = 'sepia';
	} catch {
		// Unreadable storage: follow the system with the default surface.
	}
	var dark = theme === 'dark' || (theme === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
	root.setAttribute('data-surface', surface);
	root.setAttribute('data-theme', dark ? 'dark' : 'light');
	root.style.colorScheme = dark ? 'dark' : 'light';
})();
