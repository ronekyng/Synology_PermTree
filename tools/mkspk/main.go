// Command mkspk packs a Synology package.
//
//	mkspk -inner -in payload -out package.tgz   # inner payload (tar.gz)
//	mkspk -in staging -out permtree.spk          # outer package (tar)
package main

import (
	"archive/tar"
	"compress/gzip"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func main() {
	var (
		in    = flag.String("in", "", "input directory")
		out   = flag.String("out", "", "output file")
		inner = flag.Bool("inner", false, "pack as package.tgz (gzip + 0755 for executables)")
	)
	flag.Parse()
	if *in == "" || *out == "" {
		flag.Usage()
		os.Exit(2)
	}
	if err := pack(*in, *out, *inner); err != nil {
		log.Fatal(err)
	}
}

func pack(dir, out string, inner bool) error {
	var w io.Writer
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()

	var gz *gzip.Writer
	if inner {
		gz = gzip.NewWriter(f)
		w = gz
	} else {
		w = f
	}
	tw := tar.NewWriter(w)

	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		mode := int64(0644)
		if isExecutable(rel, inner) {
			mode = 0755
		}
		hdr := &tar.Header{
			Name:     rel,
			Mode:     mode,
			Size:     info.Size(),
			ModTime:  time.Now(),
			Typeflag: tar.TypeReg,
			Uname:    "root",
			Gname:    "root",
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		src, err := os.Open(p)
		if err != nil {
			return err
		}
		defer src.Close()
		_, err = io.Copy(tw, src)
		return err
	})
	if err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	if gz != nil {
		if err := gz.Close(); err != nil {
			return err
		}
	}
	fmt.Printf("wrote %s (%s)\n", out, humanSize(out))
	return nil
}

func isExecutable(rel string, inner bool) bool {
	if strings.HasPrefix(rel, "scripts/") {
		return true
	}
	if inner && strings.HasPrefix(rel, "bin/") {
		return true
	}
	return strings.HasSuffix(rel, ".sh") || strings.HasSuffix(rel, ".cgi")
}

func humanSize(p string) string {
	st, err := os.Stat(p)
	if err != nil {
		return "?"
	}
	return fmt.Sprintf("%.1f MB", float64(st.Size())/(1024*1024))
}
