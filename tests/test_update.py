import copy,json,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch,Mock
from types import SimpleNamespace
from PIL import Image
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'pipeline'))
import update

def metadata(last=2023):
    return {'data':[{'id':'62620','iso3':'KOR','doi':update.CONFIG['doi'],'files':[update.CONFIG['file_prefix']+f'kor_viirs_nvf_{year}_100m_v1.tif' for year in range(2015,last+1)]}]}

def fake_site(path,years=(2015,2016),tag='old'):
    path.mkdir(parents=True);(path/'index.html').write_text(tag,encoding='utf-8');(path/'data').mkdir();(path/'art').mkdir()
    Image.new('RGB',(640,360),'#17232b').save(path/'art/frame.webp','WEBP',quality=80)
    regions=[]
    for name in ['seoul','busan','jeju']:
        frames=[{'year':y,'url':'art/frame.webp'} for y in years]
        regions.append({'id':name,'coverage_pct':90,'means':[1]*len(years),'render':{'absolute':frames,'change':frames}})
    update.write_json(path/'data/manifest.json',{'years':list(years),'regions':regions})

def interactive_files(path):
    for relative in update.VIEWER_FILES:
        file=path/relative;file.parent.mkdir(parents=True,exist_ok=True);file.write_text('viewer dependency',encoding='utf-8')
    manifest=update.read_json(path/'data/manifest.json');manifest['webgl']={'version':1}
    update.write_json(path/'data/manifest.json',manifest)

class UpdateTests(unittest.TestCase):
    def test_unchanged_metadata_does_not_require_rendering(self):
        p=update.make_plan(metadata(),list(range(2015,2024)))
        self.assertFalse(p['needs_build']);self.assertEqual(p['new_years'],[])

    def test_new_contiguous_observation_requests_one_new_year(self):
        p=update.make_plan(metadata(2024),list(range(2015,2024)))
        self.assertTrue(p['needs_build']);self.assertEqual(p['new_years'],[2024]);self.assertEqual(p['years'][0],2015)

    def test_gap_or_changed_product_is_review_needed(self):
        m=metadata(2024);m['data'][0]['files'].pop(3)
        with self.assertRaises(update.ReviewNeeded):update.make_plan(m,list(range(2015,2024)))
        m=metadata();m['data'][0]['id']='new-product'
        with self.assertRaises(update.ReviewNeeded):update.official_files(m)
        m=metadata();m['data'][0]['doi']='another-product'
        with self.assertRaises(update.ReviewNeeded):update.official_files(m)

    def test_changed_source_host_is_rejected(self):
        m=metadata();m['data'][0]['files'][0]=m['data'][0]['files'][0].replace('data.worldpop.org','example.org')
        with self.assertRaises(update.ReviewNeeded):update.official_files(m)

    def test_replay_only_accepts_existing_observed_years(self):
        p=update.make_plan(metadata(),list(range(2015,2024)),replay=2022)
        self.assertEqual(p['years'][-1],2022);self.assertTrue(p['historical_replay'])
        with self.assertRaises(update.ReviewNeeded):update.make_plan(metadata(),[],replay=2024)

    def test_incomplete_art_never_replaces_published_site(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);old=d/'dist';new=d/'stage';fake_site(old);fake_site(new,tag='new')
            (new/'art/frame.webp').unlink()
            with self.assertRaises(ValueError):update.promote(new,old,d/'history')
            self.assertEqual((old/'index.html').read_text(),'old')

    def test_failed_swap_rolls_back_existing_site(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);old=d/'dist';new=d/'stage';fake_site(old);fake_site(new,tag='new')
            rename=Path.rename
            def fail_new(self,target):
                if self==new:raise OSError('simulated failed move')
                return rename(self,target)
            with patch.object(Path,'rename',fail_new):
                with self.assertRaises(OSError):update.promote(new,old,d/'history')
            self.assertEqual((old/'index.html').read_text(),'old')

    def test_success_preserves_previous_edition_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);old=d/'dist';new=d/'stage';fake_site(old);fake_site(new,range(2015,2024),'new')
            result=update.promote(new,old,d/'history')
            self.assertEqual((old/'index.html').read_text(),'new');self.assertEqual((Path(result['previous_edition'])/'index.html').read_text(),'old')
            self.assertFalse(update.make_plan(metadata(),update.read_json(old/'data/manifest.json')['years'])['needs_build'])

    def test_concurrent_update_is_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'update.lock'
            with update.update_lock(p):
                with self.assertRaises(RuntimeError):
                    with update.update_lock(p):pass
            self.assertFalse(p.exists())

    def test_non_finite_values_block_publishing(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'dist';fake_site(p);m=update.read_json(p/'data/manifest.json');m['regions'][0]['means'][0]=float('nan');update.write_json(p/'data/manifest.json',m)
            with self.assertRaises(ValueError):update.validate_site(p)

    def test_missing_3d_data_preserves_previous_site(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);old=d/'dist';new=d/'stage';fake_site(old);fake_site(new,tag='new');interactive_files(new)
            validator=Mock(side_effect=ValueError('Incomplete 3D frame'))
            with patch.dict(sys.modules,{'export_web3d':SimpleNamespace(validate=validator)}):
                with self.assertRaises(ValueError):update.promote(new,old,d/'history')
            self.assertEqual((old/'index.html').read_text(),'old')
            validator.assert_called_once_with(new,expected_years=[2015,2016])

    def test_incomplete_observation_map_data_preserves_previous_site(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);old=d/'dist';new=d/'stage';fake_site(old);fake_site(new,tag='new');interactive_files(new)
            geometry_validator=Mock(return_value={'status':'valid'})
            grid_validator=Mock(side_effect=ValueError('Missing 500m observation grid'))
            with patch.dict(sys.modules,{'export_web3d':SimpleNamespace(validate=geometry_validator),
                                         'export_read_study':SimpleNamespace(validate=grid_validator)}):
                with self.assertRaisesRegex(ValueError,'500m observation grid'):
                    update.promote(new,old,d/'history')
            self.assertEqual((old/'index.html').read_text(),'old')
            self.assertEqual((new/'index.html').read_text(),'new')
            grid_validator.assert_called_once_with(new)

    def test_missing_vendor_blocks_3d_publication(self):
        for module in ('OrbitControls.js','LineSegments2.js','LineSegmentsGeometry.js','LineMaterial.js'):
            with self.subTest(module=module), tempfile.TemporaryDirectory() as d:
                d=Path(d);fake_site(d/'stage');interactive_files(d/'stage')
                (d/'stage/vendor'/module).unlink()
                with self.assertRaisesRegex(ValueError,'dependency'):update.validate_site(d/'stage')

    def test_gallery_and_records_dependencies_are_required_together(self):
        for name in ('records.html','gallery.js','gallery.css','gallery-geometry.mjs','gallery-surface.mjs','gallery-reading.mjs','gallery-boundaries.mjs','gallery-magnitude.mjs','gallery-geography.mjs','gallery-baseline.mjs','change-study.html','change-study.css','change-study.js','read-study.html','read-study.css','read-study.js','read-study-model.mjs','gallery-playback.mjs'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as d:
                staged=Path(d)/'stage';fake_site(staged);interactive_files(staged)
                (staged/name).unlink()
                with self.assertRaisesRegex(ValueError,'dependency'):
                    update.validate_site(staged)

    def test_viewer_cannot_silently_publish_without_3d_manifest(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'stage';fake_site(p);(p/'viewer3d.js').write_text('3D enabled')
            with self.assertRaisesRegex(ValueError,'3D data manifest'):update.validate_site(p)

    def test_new_editions_require_3d_but_old_replays_remain_readable(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'stage';fake_site(p);m=update.validate_site(p)
            with self.assertRaisesRegex(ValueError,'3D data manifest'):update.validate_interactive_art(p,m,required=True)

    def test_monthly_template_copy_includes_renderer_vendor_not_observation_geometry(self):
        with tempfile.TemporaryDirectory() as d:
            d=Path(d);source=d/'source';destination=d/'copy';fake_site(source);interactive_files(source)
            for name in ['app.js','style.css']:(source/name).write_text(name)
            for name in ('read-study.html','read-study.css','read-study.js','read-study-model.mjs'):
                (source/name).write_text('specific content for '+name,encoding='utf-8')
            (source/'vendor/extra-license.txt').write_text('extra vendor license')
            (source/'assets/geometry').mkdir(parents=True);(source/'assets/geometry/old.bin.gz').write_bytes(b'old observation')
            update.copy_interactive_viewer(source,destination)
            self.assertTrue(all((destination/f).exists() for f in update.VIEWER_FILES))
            for name in ('records.html','gallery.js','gallery.css','gallery-geometry.mjs','gallery-surface.mjs','gallery-reading.mjs','gallery-boundaries.mjs','gallery-magnitude.mjs','gallery-geography.mjs','gallery-baseline.mjs','change-study.html','change-study.css','change-study.js','read-study.html','read-study.css','read-study.js','read-study-model.mjs','gallery-playback.mjs'):
                self.assertEqual((destination/name).read_bytes(),(source/name).read_bytes())
            self.assertTrue((destination/'vendor/extra-license.txt').is_file())
            self.assertFalse((destination/'assets/geometry').exists())

    def test_broken_nested_recent_edition_blocks_complete_site_publish(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'stage';fake_site(p);update.write_json(p/'recent/data/manifest.json',{})
            with self.assertRaises(ValueError):update.validate_site(p)

if __name__=='__main__':unittest.main()
