package com.hafij.inkwell;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.List;

/**
 * Read-only access to the PDF copies made by Share. Not exported: an app can open one only
 * through the permission that comes with the share itself.
 */
public class ShareProvider extends ContentProvider {
    private static final long KEEP_MS = 24L * 3600 * 1000;

    private static File dir(Context c) {
        return new File(c.getCacheDir(), "share");
    }

    /** Save the copy to share and return its address. Copies older than a day are removed. */
    static Uri put(Context c, String name, byte[] bytes) throws IOException {
        File root = dir(c);
        File[] old = root.listFiles();
        long now = System.currentTimeMillis();
        if (old != null) for (File d : old) {
            if (now - d.lastModified() < KEEP_MS) continue;
            File[] in = d.listFiles();
            if (in != null) for (File f : in) f.delete();
            d.delete();
        }
        String id = Long.toString(System.nanoTime(), 36);
        File d = new File(root, id);
        if (!d.mkdirs()) throw new IOException("no space for the shared copy");
        File f = new File(d, name);
        try (FileOutputStream o = new FileOutputStream(f)) { o.write(bytes); }
        return new Uri.Builder().scheme("content").authority(c.getPackageName() + ".share").appendPath(id).appendPath(name).build();
    }

    private File file(Uri u) throws FileNotFoundException {
        List<String> p = u.getPathSegments();
        if (getContext() == null || p.size() != 2) throw new FileNotFoundException();
        try {
            File root = dir(getContext()).getCanonicalFile();
            File f = new File(new File(root, p.get(0)), p.get(1)).getCanonicalFile();
            if (!f.getPath().startsWith(root.getPath() + File.separator) || !f.isFile()) throw new FileNotFoundException();
            return f;
        } catch (FileNotFoundException e) {
            throw e;
        } catch (IOException e) {
            throw new FileNotFoundException();
        }
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri u) { return "application/pdf"; }

    @Override
    public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("read only");
        return ParcelFileDescriptor.open(file(u), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri u, String[] cols, String sel, String[] args, String order) {
        if (cols == null) cols = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor c = new MatrixCursor(cols, 1);
        try {
            File f = file(u);
            Object[] row = new Object[cols.length];
            for (int i = 0; i < cols.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) row[i] = f.getName();
                else if (OpenableColumns.SIZE.equals(cols[i])) row[i] = f.length();
            }
            c.addRow(row);
        } catch (FileNotFoundException ignored) { }
        return c;
    }

    @Override public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
}
