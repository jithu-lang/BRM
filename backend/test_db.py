import psycopg2
import traceback

try:
    print("Testing PostgreSQL connection...")

    conn = psycopg2.connect(
        host="127.0.0.1",
        port=5432,
        dbname="bank_reconciliation",
        user="postgres",
        password="Sujit@1872003",
        connect_timeout=5
    )

    print("CONNECTED SUCCESSFULLY!")

    cur = conn.cursor()

    cur.execute("""
        SELECT
            current_database(),
            current_user,
            inet_server_addr(),
            inet_server_port();
    """)

    print("Connection details:", cur.fetchone())

    cur.close()
    conn.close()

except Exception as e:
    print("CONNECTION FAILED!")
    print("Error type:", type(e).__name__)
    print("Error message:", str(e))
    traceback.print_exc()