import { APP_VERSION } from './version.js';

const footer = document.createElement('footer');
footer.className = 'site-footer';
footer.textContent = `Zombies Tools v${APP_VERSION}`;
document.body.appendChild(footer);
