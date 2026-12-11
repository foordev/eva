/**
 * One entry for every React island on the page.
 *
 * The transcript, the dialog and the composer are separate components, but they
 * share one React runtime, and three bundles would have meant three copies of it
 * in the repo. Each module mounts itself into its own element, so importing them
 * in order is all this file has to do.
 */
import "./bundle-guard";
import "./thread";
import "./rail";
import "./dialog-island";
import "./controls";
