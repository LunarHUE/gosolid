package codegen

import (
	"go/ast"
	"go/token"
	"go/types"
	"strings"
)

// docIndex finds the doc comments of types and struct fields.
type docIndex struct {
	source sourceFunc
	// byPos maps the position of a type or field name in the analyzed
	// package's files to its doc.
	byPos map[token.Pos]string
	// byName maps a package path to the docs of its types ("Type") and
	// their fields ("Type.Field"). It is filled from source on demand,
	// because types read from export data have no comments and their
	// positions don't match a fresh parse.
	byName map[string]map[string]string
}

func newDocIndex(source sourceFunc) *docIndex {
	return &docIndex{source: source, byPos: map[token.Pos]string{}, byName: map[string]map[string]string{}}
}

// add indexes files. pkgPath is empty for the analyzed package, which is
// looked up by position.
func (d *docIndex) add(pkgPath string, files ...*ast.File) {
	names := d.byName[pkgPath]
	for _, f := range files {
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.GenDecl:
				for _, spec := range n.Specs {
					ts, ok := spec.(*ast.TypeSpec)
					if !ok {
						continue
					}
					doc := ts.Doc
					if doc == nil && !n.Lparen.IsValid() {
						doc = n.Doc
					}
					d.byPos[ts.Name.Pos()] = text(doc)
					if names == nil {
						continue
					}
					names[ts.Name.Name] = text(doc)
					if st, ok := ts.Type.(*ast.StructType); ok {
						for _, field := range st.Fields.List {
							for _, id := range field.Names {
								names[ts.Name.Name+"."+id.Name] = fieldText(field)
							}
						}
					}
				}
			case *ast.StructType:
				for _, field := range n.Fields.List {
					for _, id := range field.Names {
						d.byPos[id.Pos()] = fieldText(field)
					}
				}
			}
			return true
		})
	}
}

func (d *docIndex) typeDoc(obj *types.TypeName) string {
	if doc, ok := d.byPos[obj.Pos()]; ok {
		return doc
	}
	return d.named(obj.Pkg(), obj.Name())
}

// fieldDoc returns the doc of field v, which belongs to the struct
// underlying owner. owner is nil for unnamed structs.
func (d *docIndex) fieldDoc(v *types.Var, owner *types.TypeName) string {
	if doc, ok := d.byPos[v.Pos()]; ok {
		return doc
	}
	if owner == nil {
		return ""
	}
	return d.named(owner.Pkg(), owner.Name()+"."+v.Name())
}

func (d *docIndex) named(pkg *types.Package, key string) string {
	if pkg == nil || d.source == nil {
		return ""
	}
	names, ok := d.byName[pkg.Path()]
	if !ok {
		names = map[string]string{}
		d.byName[pkg.Path()] = names
		d.add(pkg.Path(), d.source(pkg.Path())...)
	}
	return names[key]
}

func fieldText(f *ast.Field) string {
	if f.Doc != nil {
		return text(f.Doc)
	}
	return text(f.Comment)
}

func text(c *ast.CommentGroup) string {
	if c == nil {
		return ""
	}
	return strings.TrimSpace(c.Text())
}
