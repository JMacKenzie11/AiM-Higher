"use client";

import { useEffect, useId, useRef, useState } from "react";
import { archiveWorkshopDesignAction, deleteWorkshopDesignAction } from "@/lib/workshop/actions";
import styles from "./DesignMenu.module.css";

// A workshop design's ⋯ menu (0333): Archive (or Restore), and Delete
// while nothing in it is confirmed. Each asks first, in place.
export function DesignMenu({
  designId,
  title,
  currentId,
  canDelete,
  archived,
}: {
  designId: string;
  title: string;
  // The design the page is showing: archiving or deleting it leaves the page.
  currentId: string;
  canDelete: boolean;
  archived: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState<null | "archive" | "delete">(null);
  const wrap = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const self = designId === currentId;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className={styles.wrap} ref={wrap}>
      <button
        type="button"
        className={styles.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`More for ${title}`}
        onClick={() => setOpen((v) => !v)}
      >
        ⋯
      </button>
      {open ? (
        <div className={styles.menu} id={menuId} role="menu">
          {archived ? (
            <form action={archiveWorkshopDesignAction}>
              <input type="hidden" name="design_id" value={designId} />
              <input type="hidden" name="restore" value="1" />
              <input type="hidden" name="back" value={currentId} />
              <button type="submit" role="menuitem" className={styles.item}>
                Restore
                <small>Put it back in the list.</small>
              </button>
            </form>
          ) : (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              onClick={() => {
                setAsk("archive");
                setOpen(false);
              }}
            >
              {self ? "Archive this design" : "Archive"}
              <small>{canDelete ? "Hide it from the list." : "Hide it. Its design still carries forward."}</small>
            </button>
          )}
          {canDelete ? (
            <button
              type="button"
              role="menuitem"
              className={`${styles.item} ${styles.danger}`}
              onClick={() => {
                setAsk("delete");
                setOpen(false);
              }}
            >
              {self ? "Delete this design" : "Delete"}
              <small>Nothing is confirmed in it, so it can go.</small>
            </button>
          ) : null}
        </div>
      ) : null}
      {ask ? (
        <div className={ask === "delete" ? `${styles.confirm} ${styles.confirmDanger}` : styles.confirm} role="alertdialog" aria-label={ask === "delete" ? "Delete this design?" : "Archive this design?"}>
          <p>
            {ask === "delete" ? (
              <>
                <b>Delete {self ? "this design" : `“${title}”`}?</b> Its transcripts go with it. This can&apos;t be undone.
              </>
            ) : (
              <>
                <b>Archive {self ? "this design" : `“${title}”`}?</b> It leaves the list. <i>Show archived</i> brings it back.
              </>
            )}
          </p>
          <div className={styles.confirmRow}>
            <form action={ask === "delete" ? deleteWorkshopDesignAction : archiveWorkshopDesignAction}>
              <input type="hidden" name="design_id" value={designId} />
              <input type="hidden" name="back" value={currentId} />
              <button type="submit" className={ask === "delete" ? styles.red : styles.plain}>
                {ask === "delete" ? "Delete" : "Archive"}
              </button>
            </form>
            <button type="button" className={styles.plain} onClick={() => setAsk(null)}>
              {ask === "delete" ? "Keep it" : "Cancel"}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
