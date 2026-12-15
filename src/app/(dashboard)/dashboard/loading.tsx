import styles from "./loading.module.css";

// Shown at once while a dashboard page loads; the sidebar and top bar stay in place.
export default function DashboardLoading() {
  return (
    <div className={styles.wrap} role="status" aria-live="polite" aria-label="جارٍ تحميل الصفحة">
      <div className={styles.head}>
        <span className={`${styles.bar} ${styles.title}`} />
        <span className={`${styles.bar} ${styles.lead}`} />
      </div>
      <div className={styles.cards}>
        {[0, 1, 2].map((i) => <span key={i} className={styles.card} />)}
      </div>
      <div className={styles.panel}>
        {[0, 1, 2, 3, 4].map((i) => <span key={i} className={`${styles.bar} ${styles.row}`} />)}
      </div>
    </div>
  );
}
