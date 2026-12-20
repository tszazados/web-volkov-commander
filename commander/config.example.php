<?php
// Másold config.php néven api.php mellé, és írd be, milyen címeken éred el a Commandert.
// Más névvel érkező kérést a Commander elutasít: így egy idegen domain nem irányíthatja ide a böngészőt.
// Copy this to config.php next to api.php and list the host names the Commander is reached by.
const ALLOWED_HOSTS = ['example.com', '203.0.113.7'];
