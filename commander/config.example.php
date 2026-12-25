<?php
// Másold config.php néven api.php mellé, és írd be, milyen címeken éred el a Commandert.
// Más névvel érkező kérést a Commander elutasít: így egy idegen domain nem irányíthatja ide a böngészőt.
// Copy this to config.php next to api.php and list the host names the Commander is reached by.
const ALLOWED_HOSTS = ['example.com', '203.0.113.7'];

// These separate files have no password of their own, so they only read, and run no commands. Remove the // only if the web
// server asks for a password before this folder: then they can do everything. (Without a password don't put them on a server
// at all: whoever opens them can read every file PHP can.)
// const FULL_ACCESS = true;
