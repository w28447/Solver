import { APP_VERSION_BASE } from './version.js';

const footer = document.createElement('footer');
footer.className = 'site-footer';
footer.textContent = `Zombies Tools v${APP_VERSION_BASE}`;
document.body.appendChild(footer);
