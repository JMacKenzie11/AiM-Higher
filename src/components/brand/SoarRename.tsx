"use client";

import { useEffect } from "react";

// SOAR demo (lib/brand/instance-brand.ts): Aimee is called "SOAR-In"
// (Jason, 2026-12-04). The name is written into some 57 components and
// into Aimee's own replies, so rather than thread a prop through all of
// them for a temporary demo, this swaps the word on the page: text and
// the attributes people read (aria-label, title, placeholder, alt),
// including text that streams in later. What people type is left alone.
// Mounted only when the switch is on.
//
// A text node is only changed once React has hydrated its element
// (React tags a hydrated element with its fiber): changing one React has yet to hydrate
// fails hydration, and streamed parts of a page hydrate late. So the
// page is rescanned for a few seconds after each load, as those parts
// come in. Attributes are safe at once (React warns on an attribute
// mismatch, it does not fail).

const FROM = /Aimee/g;
const TO = "SOAR-In";
const ATTRS = ["aria-label", "title", "placeholder", "alt"] as const;
const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "CODE", "PRE"]);

function editable(el: Element | null): boolean {
  for (let n = el; n; n = n.parentElement) {
    if (SKIP.has(n.tagName)) return true;
    if ((n as HTMLElement).isContentEditable) return true;
  }
  return false;
}

function hydrated(node: Node | null): boolean {
  return !!node && Object.keys(node).some((k) => k.startsWith("__reactFiber$"));
}

function renameText(node: Text) {
  const v = node.nodeValue;
  if (!v || !v.includes("Aimee") || !hydrated(node.parentElement)) return;
  if (!editable(node.parentElement)) node.nodeValue = v.replace(FROM, TO);
}

function renameAttrs(el: Element) {
  if (editable(el.parentElement) && el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v && v.includes("Aimee")) el.setAttribute(a, v.replace(FROM, TO));
  }
}

function renameTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return renameText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  renameAttrs(el);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) renameText(n as Text);
    else renameAttrs(n as Element);
  }
}

export function SoarRename() {
  useEffect(() => {
    const renameTitle = () => {
      if (document.title.includes("Aimee")) document.title = document.title.replace(FROM, TO);
    };
    renameTree(document.body);
    renameTitle();
    let scans = 0;
    const rescan = window.setInterval(() => {
      renameTree(document.body);
      if (++scans >= 20) window.clearInterval(rescan);
    }, 500);
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "characterData") renameText(r.target as Text);
        else if (r.type === "attributes") renameAttrs(r.target as Element);
        else r.addedNodes.forEach(renameTree);
      }
      renameTitle();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...ATTRS],
    });
    const titleEl = document.querySelector("title");
    const titleObserver = new MutationObserver(renameTitle);
    if (titleEl) titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return () => {
      window.clearInterval(rescan);
      observer.disconnect();
      titleObserver.disconnect();
    };
  }, []);
  return null;
}
